'use strict';

const express = require('express');
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { CATEGORY: translationCategory } = require('./historyTranslation');
const { PLACE_LINK_CATEGORY, loadExistingCity } = require('./historianPlaceLink');

const rerollLimit = 3;
const randomBatchSize = 16;
const topics = {
    places: { title: /현|縣|진|鎭|성|城|지명/, linked: 'place', coordinates: true, marker: true },
    people: { title: /왕|王|장군|將軍|사신|使臣|인물|임명|拜/, linked: 'person' },
    archives: { translation: true },
    skies: { title: /일식|日食|日蝕|지진|地震|가뭄|旱|우박|雨雹|폭우|大雨/, coordinates: true },
    campaigns: { title: /전투|공격|침입|행군|축성|국경|강역|侵|伐|築城|攻/, coordinates: true, marker: true }
};
const dayInKorea = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const number = value => typeof value === 'number' && Number.isFinite(value);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const nonempty = { $type: 'string', $regex: /\S/ };
const empty = { $in: ['', null] };

function readText(value, max, label, required = true) {
    if (value == null && !required) return '';
    if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
        fail(400, `${label}을(를) 확인해 주세요. 최대 ${max.toLocaleString('ko-KR')}자입니다.`);
    }
    return value.trim();
}

const markerTypes = new Set(['city', 'natural_mountain', 'natural_river', 'natural_sea', 'natural_tomb',
    'natural_temple', 'natural_palace', 'natural_mine', 'natural_port', 'natural_kiln', 'natural_farmland',
    'natural_hunting', 'natural_construction', 'natural_other']);
const evidenceTypes = new Set(['geography', 'oldmap', 'literature', 'other']);
const heroTypes = new Set(['general', 'king', 'emperor', 'president', 'civilian', 'hojok', 'khan', 'brigand']);

function readYear(value, label, required = true) {
    if (value == null && !required) return null;
    if (!Number.isInteger(value) || value < -10000 || value > 2100) fail(400, `${label}를 확인해 주세요.`);
    return value;
}

function readUrl(value, label) {
    const input = readText(value, 2000, label, false);
    if (!input) return '';
    const url = URL.parse(input);
    if (!url || !['http:', 'https:'].includes(url.protocol) || /["'<>]/.test(input)) {
        fail(400, `${label}는 HTTP 또는 HTTPS 주소를 입력해 주세요.`);
    }
    return url.href;
}

function heroFields(body) {
    const month = body.recordMonth;
    if (!Number.isInteger(month) || month < 1 || month > 12) fail(400, '기록 월은 1~12월로 입력해 주세요.');
    let heroResearch = null;
    if (body.createPerson === true) {
        if (!heroTypes.has(body.personType)) fail(400, '영웅 유형을 선택해 주세요.');
        const start_year = readYear(body.personYear, '활동 시작 연도');
        const end_year = readYear(body.personEndYear, '활동 종료 연도', false);
        if (end_year != null && end_year < start_year) fail(400, '활동 종료 연도는 시작 연도 이후여야 합니다.');
        heroResearch = {
            create_new_hero: true,
            name_ko: readText(body.personName, 100, '영웅 이름'),
            name_zh: readText(body.personHanja, 100, '한자명', false),
            faction: readText(body.personFaction, 100, '소속/국가'),
            title: readText(body.personTitle, 150, '직함/요약', false),
            hero_type: body.personType, start_year, end_year
        };
    }
    return { category: 'hero_research', year: readYear(body.recordYear, '연도'), month,
        source: readText(body.recordSource, 200, '출전'), evidence: readUrl(body.referenceUrl, '참고 URL'), heroResearch };
}

async function markerFields(body, content, countries, session) {
    const { placeType, evidenceType } = body;
    if (!markerTypes.has(placeType)) fail(400, '지명 유형을 선택해 주세요.');
    if (!evidenceTypes.has(evidenceType)) fail(400, '증거 유형을 선택해 주세요.');
    const natural = placeType !== 'city';
    let countryId = null;
    let newCountryName = null;
    if (!natural) {
        if (body.countryId === '__new__') newCountryName = readText(body.newCountryName, 100, '새 국가명');
        else {
            if (typeof body.countryId !== 'string' || !/^[a-f\d]{24}$/i.test(body.countryId)
                || !await countries.findOne({ _id: new ObjectId(body.countryId) }, { projection: { _id: 1 }, session })) {
                fail(400, '소속 국가를 선택해 주세요.');
            }
            countryId = body.countryId;
        }
    }
    const startYear = natural ? -5000 : readYear(body.markerStart, '시작 연도');
    const endYear = natural ? null : readYear(body.markerEnd, '종료 연도', false);
    if (endYear != null && endYear < startYear) fail(400, '종료 연도는 시작 연도 이후여야 합니다.');
    return {
        category: evidenceType, placeType, description: content, evidence: readUrl(body.referenceUrl, '참고 URL'),
        photo: readUrl(body.photoUrl, '상단 이미지 URL') || null,
        is_natural_feature: natural, natural_feature_type: natural ? placeType.slice('natural_'.length) : null,
        country_id: countryId, new_country_name: newCountryName, start_year: startYear, end_year: endYear,
        is_capital: !natural && body.isCapital === true
    };
}

function getTopic(dept) {
    if (typeof dept !== 'string' || !Object.hasOwn(topics, dept)) fail(400, '부서를 확인해 주세요.');
    return topics[dept];
}

function extractRecord(record, type) {
    const entry = [record.records?.chinese, record.records?.foreign].find(item => item?.content?.trim())
        || record.records?.korean;
    return {
        recordId: String(record._id), type,
        title: record.title || record.event_name || '제목 없는 사료',
        source: record.source || entry?.source || '사료 DB',
        original: String(record.content || entry?.content || record.comment || ''),
        year: record.year == null ? null : Number(record.year), month: Number(record.month) || 1
    };
}

function recordKey(record) {
    const original = String(record.original || '').normalize('NFKC').replace(/\s+/g, '');
    if (!original) return null;
    return createHash('sha256').update(JSON.stringify([record.year, record.month, original])).digest('base64');
}

function rememberRecord(seen, record) {
    if (!record?.recordId) return;
    seen.ids.add(String(record.recordId));
    const key = recordKey(record);
    if (key) seen.keys.add(key);
}

function createHistorianMissionsRouter({ collections, verifyToken, getMongoClient, translationService,
    loadRankings, ranks, getWorkflowPermissions, invalidate }) {
    const router = express.Router();
    const states = collections.historianMissionStates;
    const contributions = collections.contributions;
    const records = { source: collections.sourceRecords, history: collections.history };

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    router.use(verifyToken);

    const endpoint = handler => (req, res, next) => {
        Promise.resolve(handler(req, res)).catch(next);
    };

    async function officer(req, session) {
        const auth = req.user;
        if (auth.isGuest || !ObjectId.isValid(auth.userId)) fail(403, '임관한 사관이 이용할 수 있습니다.');
        const user = await collections.users.findOne({ _id: new ObjectId(auth.userId) }, { session });
        if (!user || user.isGuest || user.isLocked || user.username === '서긍') fail(403, '임관한 사관이 이용할 수 있습니다.');
        return user;
    }

    async function transaction(req, work) {
        const user = await officer(req);
        try {
            await states.updateOne({ _id: user._id }, { $setOnInsert: { createdAt: new Date() } }, { upsert: true });
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
        const session = getMongoClient().startSession();
        try {
            return await session.withTransaction(async () => {
                const currentUser = await officer(req, session);
                const state = await states.findOne({ _id: currentUser._id }, { session });
                return work(currentUser, state, session);
            });
        } finally {
            await session.endSession();
        }
    }

    const autoRanks = [...ranks.tiers].reverse();

    const rerolls = (state, day = dayInKorea()) => ({
        limit: rerollLimit,
        remaining: Math.max(0, rerollLimit - (state?.day === day ? state.used || 0 : 0)),
        day
    });

    async function profile(user, state) {
        const ranked = (await loadRankings()).find(item => String(item._id) === String(user._id));
        const points = ranked?.totalScore ?? ranked?.score ?? 0;
        const next = autoRanks.find(tier => tier.minScore > points);
        const current = autoRanks.findLast(tier => tier.minScore <= points) || autoRanks[0];
        const appointed = Boolean(ranked?.isMinister || ranked?.isDesignatedPosition);
        return {
            username: user.username, points, totalScore:points, designatedPosition:Boolean(ranked?.isDesignatedPosition),
            rank: ranked?.position || current.grade + ' ' + current.fullName,
            promotion: appointed || !next ? null : {
                points:next.minScore, rank:next.grade + ' ' + next.fullName, percent:Math.min(100, Math.floor(100 * points / next.minScore))
            },
            appointment: appointed || next ? null : { minimum: ranks.ministerTiers.at(-1).minScore },
            tutorialCompleted: Boolean(state?.tutorialCompleted), rerolls: rerolls(state),
            reward: ranks.scoreWeights.submitCount
        };
    }

    function excludes(value) {
        return String(value || '').split(',').filter(id => /^[a-f\d]{24}$/i.test(id)).slice(0, 100);
    }

    function historyQuery(topic) {
        if (topic.translation) return {
            $or: [{ 'records.chinese.content': nonempty }, { 'records.foreign.content': nonempty }],
            'records.korean.content': empty,
            'translation.content': empty
        };
        const query = { event_name: topic.title, year: { $type: 'number' } };
        if (topic.coordinates) Object.assign(query, { lat: null, lng: null, coordinates: null });
        return query;
    }

    function sourceQuery(topic) {
        if (topic.translation) return { content: { $type: 'string', $regex: /[㐀-鿿]/ }, 'translation.content': empty,
            translated_content: empty };
        const query = { title: topic.title, content: nonempty, year: { $type: 'number' } };
        if (topic.coordinates) Object.assign(query, { lat: null, lng: null, coordinates: null });
        return query;
    }

    async function available(record, type, dept, user, session, seenKeys) {
        const topic = topics[dept];
        const item = extractRecord(record, type);
        const targetId = item.recordId;
        if (!item.original.trim() || seenKeys?.has(recordKey(item))) return null;
        if (topic.coordinates && /\[\[place:/.test(item.original)) return null;
        if (topic.linked && await collections.historicalRelations.findOne({
            'subject.type': type === 'source' ? 'source_record' : 'history_record',
            'subject.id': targetId, 'object.type': topic.linked
        }, { projection: { _id: 1 }, session })) return null;
        const blocking = topic.translation ? {
            category: translationCategory, targetType: type, targetId,
            status: { $in: ['pending', 'reviewed', 'approved'] }
        } : {
            missionDept: dept, targetType: type, targetId,
            $or: [{ status: 'approved' }, { userId: user._id, status: { $in: ['pending', 'reviewed'] } }]
        };
        if (await contributions.findOne(blocking, { projection: { _id: 1 }, session })) return null;
        return { ...item, id: String(new ObjectId()), dept,
            reward: ranks.scoreWeights.submitCount };
    }

    async function seenRecords(state, user, session) {
        const seen = {
            ids: new Set(state.seenRecordIds || state.rerolled || []),
            keys: new Set(state.seenRecordKeys || [])
        };
        // Older accounts have no issue history. Preserve known submissions and recent assignments.
        if (!state.seenRecordIds) {
            const submitted = await contributions.distinct('targetId', {
                userId: { $in: [user._id, String(user._id)] },
                targetType: { $in: ['source', 'history'] },
                targetId: { $exists: true }
            }, { session });
            for (const id of submitted) if (ObjectId.isValid(id)) seen.ids.add(String(id));
        }
        for (const mission of Object.values(state.active || {})) rememberRecord(seen, mission);
        for (const replacement of Object.values(state.replaced || {})) rememberRecord(seen, replacement.mission);
        return seen;
    }

    function storedHistory(seen) {
        return { seenRecordIds: [...seen.ids], seenRecordKeys: [...seen.keys] };
    }

    async function pick(dept, seen, omitted, user, session) {
        const topic = getTopic(dept);
        const ids = [...new Set([...seen.ids, ...omitted])].map(id => new ObjectId(id));
        const types = Math.random() < 0.5 ? ['source', 'history'] : ['history', 'source'];
        const remaining = [];
        for (const type of types) {
            const filters = type === 'source' ? sourceQuery(topic) : historyQuery(topic);
            const query = { ...filters, _id: { $nin: ids } };
            const sample = await records[type].aggregate([
                { $match: query }, { $sample: { size: randomBatchSize } }
            ], { session }).toArray();

            for (const record of sample) {
                const item = await available(record, type, dept, user, session, seen.keys);
                if (item) return item;
            }
            // If the sample was full, untested candidates can still be available.
            if (sample.length === randomBatchSize) {
                remaining.push({ type, query: { ...filters, _id: { $nin: [...ids, ...sample.map(row => row._id)] } } });
            }
        }
        for (const { type, query } of remaining) {
            const cursor = records[type].find(query, { session });
            try {
                for await (const record of cursor) {
                    const item = await available(record, type, dept, user, session, seen.keys);
                    if (item) return item;
                }
            } finally {
                await cursor.close();
            }
        }
        return null;
    }

    function activeMission(state, id) {
        const mission = Object.values(state.active || {}).find(item => item.id === id);
        if (!mission) fail(409, '현재 배정된 안건을 다시 열어 주세요.');
        return mission;
    }

    router.get('/officers/me', endpoint(async (req, res) => {
        const user = await officer(req);
        res.json(await profile(user, await states.findOne({ _id: user._id })));
    }));

    router.get('/officers/me/work', endpoint(async (req, res) => {
        const user = await officer(req);
        const permission = await getWorkflowPermissions(user);
        const others = { userId: { $nin: [user._id, String(user._id)] } };
        const [review, approval] = await Promise.all([
            permission.review ? contributions.countDocuments({ status: 'pending', ...others }) : null,
            permission.approve ? contributions.countDocuments({ status: 'reviewed', ...(permission.admin ? {} : others) }) : null
        ]);
        res.json({ review, approval, admin: permission.admin });
    }));

    router.put('/officers/me/tutorial', endpoint(async (req, res) => {
        const user = await officer(req);
        await states.updateOne({ _id: user._id }, { $set: { tutorialCompleted: true } }, { upsert: true });
        res.json({ tutorialCompleted: true });
    }));

    router.get('/missions/active', endpoint(async (req, res) => {
        const user = await officer(req);
        const state = await states.findOne({ _id: user._id }, { projection: { active: 1 } });
        const missions = Object.values(state?.active || {})
            .filter(mission => mission.acceptedAt)
            .map(({ id, dept }) => ({ id, dept }));
        missions.sort((a, b) => b.id.localeCompare(a.id));
        res.json({ missions });
    }));

    router.get('/missions', endpoint(async (req, res) => {
        const dept = req.query.dept;
        getTopic(dept);
        const omitted = excludes(req.query.excludeIds);
        const result = await transaction(req, async (user, state, session) => {
            const current = state.active?.[dept];
            let invalidated = false;
            if (current && !omitted.some(id => id === current.id || id === current.recordId)) {
                const filter = topics[dept];
                const query = current.type === 'source' ? sourceQuery(filter) : historyQuery(filter);
                const record = await records[current.type].findOne({ ...query, _id: new ObjectId(current.recordId) }, { session });
                if (record && await available(record, current.type, dept, user, session)) {
                    return { mission: current, rerolls: rerolls(state) };
                }
                // The current source was resolved elsewhere, so this replacement is not a reroll.
                invalidated = true;
            }
            // An active mission can only be replaced by the metered reroll endpoint.
            if (current && omitted.some(id => id === current.id || id === current.recordId) && !invalidated) {
                return { mission: null, activeExcluded: true, rerolls: rerolls(state) };
            }
            const seen = await seenRecords(state, user, session);
            const mission = await pick(dept, seen, omitted, user, session);
            if (mission || invalidated) {
                rememberRecord(seen, mission);
                const update = { $set: storedHistory(seen) };
                if (mission) update.$set['active.' + dept] = mission;
                else update.$unset = { ['active.' + dept]: '' };
                await states.updateOne({ _id: user._id }, update, { session });
            }
            return { mission, rerolls: rerolls(state) };
        });
        res.json(result);
    }));

    router.post('/missions/:id/accept', endpoint(async (req, res) => {
        const result = await transaction(req, async (user, state, session) => {
            const mission = activeMission(state, req.params.id);
            if (mission.acceptedAt) return { mission, rerolls: rerolls(state) };
            const acceptedAt = new Date();
            await states.updateOne({ _id: user._id }, { $set: { [`active.${mission.dept}.acceptedAt`]: acceptedAt } }, { session });
            return { mission: { ...mission, acceptedAt }, rerolls: rerolls(state) };
        });
        res.json(result);
    }));

    router.post('/missions/:id/reroll', endpoint(async (req, res) => {
        const { id } = req.params;
        const result = await transaction(req, async (user, state, session) => {
            const day = dayInKorea();
            const replaced = Object.values(state.replaced || {}).find(item => item.previousId === id);
            const existingReplacement = replaced && state.active?.[replaced.mission.dept];
            if (existingReplacement && existingReplacement.id === replaced.mission.id) {
                return { mission: existingReplacement, rerolls: rerolls(state, day) };
            }
            const current = activeMission(state, id);
            const remaining = rerolls(state, day).remaining;
            if (!remaining) fail(429, '오늘의 안건 교체 횟수를 모두 사용했습니다. 한국 시간 자정에 초기화됩니다.');
            const seen = await seenRecords(state, user, session);
            const replacement = await pick(current.dept, seen, excludes(req.body?.excludeIds), user, session);
            if (!replacement) fail(409, '이 부서에 아직 받아보지 않은 안건이 없습니다.');
            rememberRecord(seen, replacement);
            const updated = { ...storedHistory(seen), day, used: rerollLimit - remaining + 1, [`active.${current.dept}`]: replacement,
                [`replaced.${current.dept}`]: { previousId: id, mission: replacement } };
            await states.updateOne({ _id: user._id }, { $set: updated }, { session });
            return { mission: replacement, rerolls: rerolls(updated, day) };
        });
        res.json(result);
    }));

    router.post('/missions/:id/submit', endpoint(async (req, res) => {
        if (!/^[a-f\d]{24}$/i.test(req.params.id)) fail(400, '안건 번호를 확인해 주세요.');
        const submissionId = new ObjectId(req.params.id);
        const result = await transaction(req, async (user, state, session) => {
            const prior = await contributions.findOne({ _id: submissionId, userId: user._id, missionDept: { $exists: true } }, { session });
            if (prior) return { submission: prior, user, state, accepted: false };
            const mission = activeMission(state, req.params.id);
            if (!mission.acceptedAt) fail(409, '임무를 수락한 뒤 연구 보고서를 제출해 주세요.');
            const seen = state.seenRecordIds ? null : await seenRecords(state, user, session);
            const topic = topics[mission.dept];
            const body = req.body || {};
            if (body.practice === true) fail(400, '연습 답안은 연습 화면에서 제출해 주세요.');
            const linkExisting = body.placeAction === 'link';
            if (linkExisting && mission.dept !== 'places') fail(400, '기존 성·도시 연결은 지리과 안건에서 이용할 수 있습니다.');
            const content = readText(body.content, 12000, topic.translation ? '국역문' : linkExisting ? '지명 연결 근거' : '연구 보고');
            const evidence = !topic.marker && mission.dept !== 'people' ? readText(body.evidence, 2000, '고증 근거') : '';
            const meta = {
                _id: submissionId, missionDept: mission.dept, targetType: mission.type, targetId: mission.recordId
            };
            const filters = mission.type === 'source' ? sourceQuery(topic) : historyQuery(topic);
            const live = await records[mission.type].findOne({ _id: new ObjectId(mission.recordId), ...filters }, { session });
            if (!live || !await available(live, mission.type, mission.dept, user, session)) {
                fail(409, '이미 연결 또는 제출된 사료입니다. 다른 안건을 받아 주세요.');
            }

            let submission;
            if (topic.translation) {
                meta.summary = readText(body.summary, 1500, '요약');
                ({ contribution: submission } = await translationService.createProposal(
                    session, user, meta, content, evidence, null, { _id: meta._id, missionDept: meta.missionDept, summary: meta.summary }
                ));
            } else {
                const coordinates = {};
                if (topic.coordinates && !linkExisting) {
                    const { lat, lng } = body;
                    if (!number(lat) || !number(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
                        fail(400, '위도(-90~90)와 경도(-180~180)를 입력해 주세요.');
                    }
                    Object.assign(coordinates, { lat, lng });
                }
                const name = linkExisting ? mission.title.slice(0, 150) : readText(body.name, 150, '제안 제목');
                let research = { category: 'historical_record', evidence };
                if (linkExisting) {
                    research = { category:PLACE_LINK_CATEGORY,
                        existingPlace:await loadExistingCity(collections, body.existingPlaceId, session),
                        evidence:readUrl(body.referenceUrl, '참고 URL') };
                } else if (topic.marker) research = await markerFields(body, content, collections.countries, session);
                else if (mission.dept === 'people') research = heroFields(body);
                submission = { ...meta, ...coordinates, name, content,
                    source: mission.source, year: mission.year, month: mission.month, ...research,
                    userId: user._id, username: user.username, status: 'pending', votes: 0, votedBy: [],
                    reviewerId: null, reviewedAt: null, createdAt: new Date() };
                await contributions.insertOne(submission, { session });
                await collections.users.updateOne({ _id: user._id }, { $inc: { totalCount: 1 } }, { session });
                await collections.activityLogs.insertOne({
                    type: 'submit', actor: user.username, actorId: String(user._id),
                    actorPosition: user.position || '', targetName: name,
                    extra: { category: submission.category, missionDept: mission.dept, contribution_id: String(submissionId) },
                    createdAt: submission.createdAt
                }, { session });
            }
            await states.updateOne({ _id: user._id }, {
                ...(seen ? { $set: storedHistory(seen) } : {}),
                $unset: { ['active.' + mission.dept]: '' }
            }, { session });
            return { submission, user, state, accepted: true };
        });
        if (result.accepted) invalidate();
        res.status(result.accepted ? 201 : 200).json({
            submission: result.submission, accepted: result.accepted,
            awarded: result.accepted ? ranks.scoreWeights.submitCount : 0,
            officer: await profile(result.user, result.state)
        });
    }));

    router.get('/missions/submissions/:id/pin', endpoint(async (req, res) => {
        const user = await officer(req);
        if (!/^[a-f\d]{24}$/i.test(req.params.id)) fail(400, '제출 번호를 확인해 주세요.');
        const pin = await contributions.findOne({
            _id: new ObjectId(req.params.id), userId: user._id, missionDept: { $exists: true },
            status: { $in: ['pending', 'reviewed'] }, lat: { $type: 'number' }, lng: { $type: 'number' }
        }, { projection: { name: 1, lat: 1, lng: 1, status: 1 } });
        if (!pin) fail(404, '검수 대기 지도 핀을 찾을 수 없습니다.');
        res.json({
            type: 'Feature', id: String(pin._id),
            geometry: { type: 'Point', coordinates: [pin.lng, pin.lat] },
            properties: { title: pin.name, status: pin.status }
        });
    }));

    router.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        if (!error.status) console.error('[사관청]', error);
        res.status(error.status || 503).json({ message: error.status ? error.message : '사관청에 연결할 수 없습니다. 잠시 뒤 다시 시도해 주세요.' });
    });
    return router;
}

module.exports = { createHistorianMissionsRouter };
