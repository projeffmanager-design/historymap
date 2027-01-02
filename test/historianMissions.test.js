'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { ObjectId } = require('mongodb');
const { createHistorianMissionsRouter } = require('../lib/historianMissions');
const { loadExistingCity, publishHistorianPlaceLink, removeHistorianPlaceLink } = require('../lib/historianPlaceLink');

const row = (title, content) => ({
    _id: new ObjectId(), title, event_name: title, content, year: 1000, month: 1,
    records: { chinese: { content } }
});

function fixture({ source = [], history = [], state = {}, submitted = [], blocked = [], city = null }) {
    const user = { _id: new ObjectId(), username: '연구 사관' };
    const samples = [];
    const submissions = [];
    const setAt = (path, value, unset = false) => {
        const parts = path.split('.');
        const last = parts.pop();
        const host = parts.reduce((node, part) => node[part] ||= {}, state);
        if (unset) delete host[last];
        else host[last] = value;
    };

    function records(rows) {
        const valueAt = (record, path) => path.split('.').reduce((item, part) => item?.[part], record);
        const matchesValue = (value, pattern) => {
            if (pattern instanceof RegExp) return typeof value === 'string' && pattern.test(value);
            if (pattern instanceof ObjectId) return pattern.equals(value);
            if (pattern === null) return value == null;
            if (typeof pattern !== 'object') return value === pattern;
            if (pattern.$not) return !matchesValue(value, pattern.$not);
            if (pattern.$in) return pattern.$in.some(entry => matchesValue(value, entry));
            if (pattern.$nin) return !pattern.$nin.some(entry => matchesValue(value, entry));
            return (!pattern.$type || typeof value === pattern.$type) &&
                (!pattern.$regex || matchesValue(value, pattern.$regex));
        };
        const matches = (record, filter) => Object.entries(filter).every(([key, pattern]) =>
            key === '$or' ? pattern.some(clause => matches(record, clause)) : matchesValue(valueAt(record, key), pattern));
        const matching = filter => rows.filter(record => matches(record, filter));
        return {
            distinct: async (field, filter) => [...new Set(matching(filter).map(record => valueAt(record, field)).filter(value => value !== undefined))],
            aggregate([{ $match }, { $sample }]) {
                samples.push($sample.size);
                return { toArray: async () => matching($match).slice(0, $sample.size) };
            },
            findOne: async query => matching(query)[0],
            find(query) {
                return { async *[Symbol.asyncIterator]() { yield* matching(query); }, close: async () => {} };
            }
        };
    }

    const app = express();
    app.use(express.json());
    app.use(createHistorianMissionsRouter({
        verifyToken(req, _res, next) {
            req.user = { userId: user._id.toString() };
            next();
        },
        getMongoClient: () => ({
            startSession: () => ({ withTransaction: work => work(), endSession: async () => {} })
        }),
        ranks: { tiers: [{ minScore:0, grade:'수습', fullName:'권무사관' }], ministerTiers:[{ minScore:2600 }], scoreWeights: { submitCount: 3 } },
        loadRankings: async () => [], invalidate() {},
        collections: {
            users: { findOne: async () => user, updateOne:async () => {} },
            activityLogs: { insertOne:async () => {} },
            castle: { findOne:async query => query._id.equals(city?._id) ? city : null },
            historianMissionStates: {
                findOne: async () => state,
                async updateOne(_match, update) {
                    for (const [key, value] of Object.entries(update.$set || {})) setAt(key, value);
                    for (const key of Object.keys(update.$unset || {})) setAt(key, null, true);
                }
            },
            contributions: {
                distinct: async () => submitted,
                insertOne: async proposal => { submissions.push(proposal); },
                findOne: async query => blocked.includes(query.targetId) ? { _id: new ObjectId() } : null
            },
            historicalRelations: { findOne: async () => null },
            sourceRecords: records(source),
            history: records(history)
        }
    }));
    return { app, state, samples, submissions };
}

async function withApi(app, run) {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve, reject) => {
            server.once('listening', resolve);
            server.once('error', reject);
        });
        await run(async (path, method = 'GET', payload) => {
            const options = payload ? { method, headers:{ 'content-type':'application/json' }, body:JSON.stringify(payload) } : { method };
            const response = await fetch('http://127.0.0.1:' + server.address().port + path, options);
            return { status: response.status, body: await response.json() };
        });
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

test('random mission selection avoids duplicates across departments and retains the active assignment', async () => {
    const alreadySubmitted = row('평양성의 기록', '제출한 적이 있는 사료');
    const first = row('개경에 온 사신', '사신이 돌아왔다');
    const sameRecord = { ...first, title:'돌아온 사신', content:'사신이 돌아왔다' };
    const copied = row('외국에 다녀온 사신', '사신이 돌아왔다 ');
    const other = row('사신 임명', '다른 사신을 임명했다');
    const { app, samples } = fixture({
        source: [alreadySubmitted, sameRecord, copied, other],
        history: [first],
        submitted: [alreadySubmitted._id.toString()]
    });

    await withApi(app, async request => {
        const issued = (await request('/missions?dept=places')).body.mission;
        assert.equal(issued.recordId, first._id.toString());
        const reopened = (await request('/missions?dept=places')).body.mission;
        assert.equal(reopened.id, issued.id);

        const people = (await request('/missions?dept=people')).body.mission;
        assert.equal(people.recordId, other._id.toString());
        assert.ok(samples.length);
    });
});

test('reroll does not repeat earlier records after the day changes or charge a reroll when no replacement exists', async () => {
    const first = row('배천현의 기록', '첫 안건');
    const second = row('평양성의 기록', '둘째 안건');
    const { app, state } = fixture({ source: [first, second] });

    await withApi(app, async request => {
        const issue = (await request('/missions?dept=places')).body;
        const rerolled = await request('/missions/' + issue.mission.id + '/reroll', 'POST');
        assert.equal(rerolled.body.mission.recordId, second._id.toString());
        assert.equal(rerolled.body.rerolls.remaining, 3);
        assert.equal(rerolled.body.mission.acceptedAt, undefined);

        const retry = await request('/missions/' + issue.mission.id + '/reroll', 'POST');
        assert.equal(retry.body.mission.id, rerolled.body.mission.id);
        assert.equal(retry.body.rerolls.remaining, 3);

        state.day = '2000-01-01';
        const exhausted = await request('/missions/' + rerolled.body.mission.id + '/reroll', 'POST');
        assert.equal(exhausted.status, 409);
        assert.equal(state.day, '2000-01-01');
        assert.equal(state.active.places.id, rerolled.body.mission.id);
    });
});

test('an exhausted random sample falls back to remaining eligible records', async () => {
    const ineligible = Array.from({ length: 16 }, (_, index) => row('평양성의 기록', '검수 중인 사료 ' + index));
    const eligible = row('평양성의 기록', '새 사료');
    const { app } = fixture({
        source: [...ineligible, eligible], blocked: ineligible.map(record => record._id.toString())
    });
    await withApi(app, async request => {
        assert.equal((await request('/missions?dept=places')).body.mission.recordId, eligible._id.toString());
    });
});


test('지리과 기존 성·도시 연결은 좌표 입력 없이 검수 대기로 접수된다', async () => {
    const article = row('배천현을 찾은 기록', '연결 후보를 조사할 원문');
    const city = { _id:new ObjectId(), name:'개경', lat:38, lng:126 };
    const { app, submissions } = fixture({ source:[article], city });
    await withApi(app, async request => {
        const { mission } = (await request('/missions?dept=places')).body;
        await request('/missions/' + mission.id + '/accept', 'POST');
        const invalid = await request('/missions/' + mission.id + '/submit', 'POST', {
            placeAction:'link', existingPlaceId:String(new ObjectId()), content:'연결 근거'
        });
        assert.equal(invalid.status,409);
        const result = await request('/missions/' + mission.id + '/submit', 'POST', {
            placeAction:'link', existingPlaceId:String(city._id), existingPlaceLabel:'클라이언트 임의 값', content:'옛 지명과 원문을 대조했습니다.'
        });
        assert.equal(result.status,201);
        assert.equal(result.body.awarded,3);
        assert.equal(submissions.length,1);
        assert.equal(submissions[0].status,'pending');
        assert.equal(submissions[0].category,'history_place_link');
        assert.deepEqual(submissions[0].existingPlace,{ id:String(city._id), label:'개경' });
        assert.equal(submissions[0].targetId,String(article._id));
        assert.equal(submissions[0].lat,undefined);
    });
});

test('기사 연결은 기존 기사와 마커를 검증하고 동일 링크를 두 번 등록하지 않는다', async () => {
    const article = { _id:new ObjectId(), event_name:'성 기록', year:1100, month:6 };
    const marker = { _id:new ObjectId(), name:'개경', location:{ coordinates:[126,38] } };
    const links = [];
    const session = {};
    const collections = {
        history:{ findOne:async () => article },
        castle:{ findOne:async (query, options) => {
            assert.deepEqual(query.is_label,{ $ne:true });
            assert.deepEqual(query.is_battle,{ $ne:true });
            assert.equal(options.session,session);
            return marker;
        } },
        historicalRelations:{
            findOne:async () => links[0],
            insertOne:async (relation, options) => {
                assert.equal(options.session,session);
                links.push(relation);
            },
            deleteOne:async (query, options) => {
                assert.equal(options.session,session);
                assert.deepEqual(query,{ source:'historian_place_link', 'context.contribution_id':'proposal-1' });
                links.pop();
            }
        }
    };
    const contribution = {
        _id:'proposal-1', targetType:'history', targetId:String(article._id), existingPlace:{ id:String(marker._id) }
    };
    await assert.rejects(() => loadExistingCity(collections,'invalid',session), { status:400 });
    await publishHistorianPlaceLink(collections,contribution,session);
    assert.equal(links[0].subject.type,'history_record');
    assert.equal(links[0].object.id,String(marker._id));
    assert.deepEqual(links[0].period,{ year:1100, month:6 });
    await assert.rejects(() => publishHistorianPlaceLink(collections,contribution,session), { status:409 });
    assert.equal(links.length,1);
    await removeHistorianPlaceLink(collections,contribution,session);
    assert.equal(links.length,0);
});


test('astronomical titles and originals go to skies while a geography proposal is replaced for free', async () => {
    const astronomy = row('달이 헌원성좌를 꿰뚫다', '乙卯 月貫軒轅右角.');
    const originalOnly = row('개경의 기록', '丙寅 月食.');
    const unrelated = row('백성을 구휼하다', '賑民');
    const place = row('금성에 사신이 왔다', '使至錦城');
    const previous = { id:String(new ObjectId()), recordId:String(astronomy._id), type:'source',
        dept:'places', title:astronomy.title, original:astronomy.content, year:astronomy.year, month:astronomy.month };
    const { app } = fixture({
        source:[astronomy, unrelated], history:[place], state:{ active:{ places:previous } }
    });
    await withApi(app, async request => {
        const places = await request('/missions?dept=places');
        assert.equal(places.body.mission.recordId, String(place._id));
        assert.equal(places.body.rerolls.remaining, 3);
        const skies = await request('/missions?dept=skies');
        assert.equal(skies.body.mission.recordId, String(astronomy._id));
    });

    const fresh = fixture({ source:[astronomy, unrelated] });
    await withApi(fresh.app, async request => {
        assert.equal((await request('/missions?dept=places')).body.mission, null);
        assert.equal((await request('/missions?dept=skies')).body.mission.recordId, String(astronomy._id));
    });

    const original = fixture({ history:[originalOnly] });
    await withApi(original.app, async request => {
        assert.equal((await request('/missions?dept=places')).body.mission, null);
        assert.equal((await request('/missions?dept=skies')).body.mission.recordId, String(originalOnly._id));
    });

    const accepted = fixture({ source:[astronomy, place], state:{ active:{ places:{...previous, acceptedAt:new Date()} } } });
    await withApi(accepted.app, async request => {
        assert.equal((await request('/missions?dept=places')).body.mission.id, previous.id);
    });
});


test('only replacing a previously accepted mission uses the daily allowance', async () => {
    const { app, state } = fixture({ source:[
        row('평양성의 기록', '첫 안건'), row('배천현의 기록', '둘째 안건'),
        row('개경에 온 사신', '셋째 안건'), row('동경에 보내다', '넷째 안건')
    ] });
    await withApi(app, async request => {
        const { mission } = (await request('/missions?dept=places')).body;
        assert.equal(mission.acceptedAt, undefined);
        assert.deepEqual((await request('/missions/active')).body.missions, []);
        const accepted = await request('/missions/' + mission.id + '/accept', 'POST');
        assert.ok(accepted.body.mission.acceptedAt);
        assert.deepEqual((await request('/missions/active')).body.missions, [{ id:mission.id, dept:'places' }]);

        const next = await request('/missions/' + mission.id + '/reroll', 'POST');
        assert.equal(next.body.rerolls.remaining, 2);
        assert.equal(next.body.mission.acceptedAt, undefined);
        assert.deepEqual((await request('/missions/active')).body.missions, []);

        state.used = 3;
        const free = await request('/missions/' + next.body.mission.id + '/reroll', 'POST');
        assert.equal(free.status, 200);
        assert.equal(free.body.rerolls.remaining, 0);
        assert.equal(free.body.mission.acceptedAt, undefined);
        await request('/missions/' + free.body.mission.id + '/accept', 'POST');
        assert.equal((await request('/missions/' + free.body.mission.id + '/reroll', 'POST')).status, 429);
    });
});

test('archive books use untranslated primary originals and keep subsequent suggestions in the selected book', async () => {
    const other = { ...row('진서 기사', '夏后氏'), source:'진서' };
    const first = { ...row('고려사 기사', '是日大雨'), source:'고려사' };
    const translated = { ...row('이미 번역한 기사', '有星出'), source:'한서', translated_content:'번역문' };
    const history = row('고려사 두 번째 기사', '王出城');
    history.records.chinese.source = '고려사';
    history.records.foreign = { source:'다른 판본', content:'二年' };
    const { app } = fixture({ source:[other, first, translated], history:[history] });
    await withApi(app, async request => {
        const list = await request('/missions/books');
        assert.deepEqual(list.body.books, ['고려사', '진서']);
        const selected = await request('/missions?dept=archives&book=' + encodeURIComponent('고려사'));
        assert.equal(selected.body.mission.book, '고려사');
        assert.equal(selected.body.mission.source, '고려사');
        const next = await request('/missions/' + selected.body.mission.id + '/reroll', 'POST');
        assert.equal(next.body.mission.source, '고려사');
        assert.notEqual(next.body.mission.recordId, selected.body.mission.recordId);
        await request('/missions/' + next.body.mission.id + '/accept', 'POST');
        const held = await request('/missions?dept=archives&book=' + encodeURIComponent('진서'));
        assert.equal(held.body.mission.id, next.body.mission.id);
        const change = await request('/missions/' + next.body.mission.id + '/reroll', 'POST', { book:'진서' });
        assert.equal(change.body.rerolls.remaining, 2);
        assert.equal(change.body.mission.recordId, String(other._id));
        assert.equal(change.body.mission.acceptedAt, undefined);
    });
});
