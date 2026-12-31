'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { ObjectId } = require('mongodb');
const { createHistorianMissionsRouter } = require('../lib/historianMissions');

const row = (title, content) => ({
    _id: new ObjectId(), title, event_name: title, content, year: 1000, month: 1,
    records: { chinese: { content } }
});

function fixture({ source = [], history = [], state = {}, submitted = [], blocked = [] }) {
    const user = { _id: new ObjectId(), username: '연구 사관' };
    const samples = [];
    const setAt = (path, value, unset = false) => {
        const parts = path.split('.');
        const last = parts.pop();
        const host = parts.reduce((node, part) => node[part] ||= {}, state);
        if (unset) delete host[last];
        else host[last] = value;
    };

    function records(rows) {
        const matching = filter => rows.filter(record => {
            if (filter._id?.$nin?.some(id => id.equals(record._id))) return false;
            if (filter._id instanceof ObjectId && !filter._id.equals(record._id)) return false;
            return (filter.title || filter.event_name)?.test(record.title) ?? true;
        });
        return {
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
        ranks: { tiers: [], scoreWeights: { submitCount: 3 } },
        collections: {
            users: { findOne: async () => user },
            historianMissionStates: {
                findOne: async () => state,
                async updateOne(_match, update) {
                    for (const [key, value] of Object.entries(update.$set || {})) setAt(key, value);
                    for (const key of Object.keys(update.$unset || {})) setAt(key, null, true);
                }
            },
            contributions: {
                distinct: async () => submitted,
                findOne: async query => blocked.includes(query.targetId) ? { _id: new ObjectId() } : null
            },
            historicalRelations: { findOne: async () => null },
            sourceRecords: records(source),
            history: records(history)
        }
    }));
    return { app, state, samples };
}

async function withApi(app, run) {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve, reject) => {
            server.once('listening', resolve);
            server.once('error', reject);
        });
        await run(async (path, method = 'GET') => {
            const response = await fetch('http://127.0.0.1:' + server.address().port + path, { method });
            return { status: response.status, body: await response.json() };
        });
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

test('random mission selection avoids duplicates across departments and retains the active assignment', async () => {
    const alreadySubmitted = row('성의 기록', '제출한 적이 있는 사료');
    const first = row('성에 온 사신', '사신이 돌아왔다');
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
    const first = row('현의 기록', '첫 안건');
    const second = row('성의 기록', '둘째 안건');
    const { app, state } = fixture({ source: [first, second] });

    await withApi(app, async request => {
        const issue = (await request('/missions?dept=places')).body;
        const rerolled = await request('/missions/' + issue.mission.id + '/reroll', 'POST');
        assert.equal(rerolled.body.mission.recordId, second._id.toString());
        assert.equal(rerolled.body.rerolls.remaining, 2);

        const retry = await request('/missions/' + issue.mission.id + '/reroll', 'POST');
        assert.equal(retry.body.mission.id, rerolled.body.mission.id);
        assert.equal(retry.body.rerolls.remaining, 2);

        state.day = '2000-01-01';
        const exhausted = await request('/missions/' + rerolled.body.mission.id + '/reroll', 'POST');
        assert.equal(exhausted.status, 409);
        assert.equal(state.day, '2000-01-01');
        assert.equal(state.active.places.id, rerolled.body.mission.id);
    });
});

test('an exhausted random sample falls back to remaining eligible records', async () => {
    const ineligible = Array.from({ length: 16 }, (_, index) => row('성의 기록', '검수 중인 사료 ' + index));
    const eligible = row('성의 기록', '새 사료');
    const { app } = fixture({
        source: [...ineligible, eligible], blocked: ineligible.map(record => record._id.toString())
    });
    await withApi(app, async request => {
        assert.equal((await request('/missions?dept=places')).body.mission.recordId, eligible._id.toString());
    });
});

