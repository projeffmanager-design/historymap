'use strict';
const catalogs = {
    goryeo:require('../public/data/goryeo-royal-lineage.json'),
    baekje:require('../public/data/baekje-royal-lineage.json'),
    silla:require('../public/data/silla-royal-lineage.json')
};
const clone = value => JSON.parse(JSON.stringify(value));
const rulerText = ['name','hanja','given','father','mother','range','blood','power','context','posthumous','keyword','quip','summary','achievement','event','neighbors','reigns','reignNote','reference'];
const epochText = ['label','title','power','transition'];
function invalid(message) { const error = new Error(message); error.status = 400; throw error; }
function text(value, max = 6000) {
    if (typeof value !== 'string' || value.length > max) invalid('글자 수 또는 입력 형식을 확인하세요.');
    return value.trim();
}
function integer(value, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) invalid('연도와 계보 선택 값을 확인하세요.');
    return value;
}
function applyEdit(data, body) {
    if (!body || !['ruler','epoch'].includes(body.type) || !body.values || typeof body.values !== 'object' || Array.isArray(body.values)) invalid('수정 대상을 확인하세요.');
    const result = clone(data), list = body.type === 'ruler' ? result.rulers : result.epochs;
    const target = body.type === 'ruler' ? list.find(row => row.id === body.id) : list[integer(body.id, 0, list.length - 1)];
    if (!target) invalid('수정할 왕을 찾을 수 없습니다.');
    const strings = body.type === 'ruler' ? rulerText : epochText;
    const numeric = body.type === 'ruler' ? ['start','end','epoch','parent'] : ['start','end','last'];
    for (const [key, value] of Object.entries(body.values)) {
        if (strings.includes(key)) {
            target[key] = text(value, key === 'achievement' ? 20000 : 6000);
            if (key === 'reference' && target[key] && !/^https?:\/\//i.test(target[key])) invalid('출처 링크는 http 또는 https 주소여야 합니다.');
        } else if (numeric.includes(key)) {
            if (key === 'parent') target[key] = value === null ? null : integer(value, 1, result.rulers.length);
            else target[key] = integer(value, key === 'epoch' ? 0 : key === 'last' || !result.dynasty || result.dynasty === 'goryeo' ? 1 : -4000, key === 'epoch' ? result.epochs.length - 1 : key === 'last' ? result.rulers.length : 9999);
        } else if (key === 'disputed' && body.type === 'ruler') {
            if (typeof value !== 'boolean') invalid('부계 이견 표기를 확인하세요.');
            target[key] = value;
        } else if (['spouses','bridge'].includes(key) && body.type === 'ruler') {
            if (!Array.isArray(value) || value.length > 100) invalid('가족 관계 목록을 확인하세요.');
            target[key] = value.map(item => text(item, 500)).filter(Boolean);
        } else if (key === 'events') {
            if (!Array.isArray(value) || value.length > 40 || value.some(item => !Array.isArray(item) || item.length !== 2)) invalid('주요 사건은 연도와 내용으로 입력하세요.');
            target.events = value.map(item => [text(item[0], 100), text(item[1], 1000)]);
        } else invalid('수정할 수 없는 항목입니다: ' + key);
    }
    if (target.start > target.end) invalid('시작 연도는 종료 연도보다 늦을 수 없습니다.');
    if (body.type === 'ruler' && (!target.name || !target.range)) invalid('왕 이름과 재위 구간을 입력하세요.');
    if (body.type === 'epoch' && (!target.label || !target.title)) invalid('시대 이름과 제목을 입력하세요.');
    const byId = new Map(result.rulers.map(row => [row.id,row]));
    for (const row of result.rulers) {
        const seen = new Set([row.id]); let parent = row.parent;
        while (parent !== null && parent !== undefined) {
            if (seen.has(parent) || !byId.has(parent)) invalid('부계 연결이 순환하거나 연결 대상이 없습니다.');
            seen.add(parent); parent = byId.get(parent).parent;
        }
    }
    return result;
}
function createRoyalLineageRouter({ collection, verifyAdmin, dynasty = 'goryeo' }) {
    const defaults = catalogs[dynasty];
    if (!defaults) throw Error('지원하지 않는 왕조입니다.');
    const KEY = 'royal-lineage:' + dynasty;
    const router = require('express').Router();
    const read = async () => {
        const doc = await collection.findOne({ _id:KEY });
        return { data:doc?.data || clone(defaults), revision:doc?.revision || 0 };
    };
    router.get('/', async (_req,res) => {
        res.set('Cache-Control','no-store');
        try { res.json(await read()); }
        catch (_) { res.status(500).json({ message:'계보 자료를 불러오지 못했습니다.' }); }
    });
    router.patch('/', verifyAdmin, async (req,res) => {
        res.set('Cache-Control','no-store');
        try {
            const input = req.body;
            if (!Number.isSafeInteger(input?.revision) || input.revision < 0) invalid('편집 버전을 확인하세요. 창을 다시 열어주세요.');
            const current = await read();
            if (input.revision !== current.revision) return res.status(409).json({ message:'다른 관리자가 먼저 수정했습니다. 입력 내용을 보관한 뒤 최신 자료에서 다시 수정하세요.' });
            const data = applyEdit(current.data,input);
            if (JSON.stringify(data) === JSON.stringify(current.data)) return res.json({ ...current, message:'변경 사항이 없습니다.' });
            const revision = current.revision + 1;
            const result = await collection.updateOne({ _id:KEY, revision:current.revision }, { $set:{ key:KEY, data, revision,
                updatedAt:new Date(), updatedBy:{ id:String(req.user?.userId || ''), name:String(req.user?.username || '') } } }, { upsert:current.revision === 0 });
            if (!result.matchedCount && !result.upsertedCount && !result.upsertedId) return res.status(409).json({ message:'저장 중 다른 수정이 발생했습니다. 입력은 유지됩니다. 최신 자료에서 다시 수정하세요.' });
            res.json({ data, revision, message:'계보를 저장했습니다.' });
        } catch (error) {
            res.status(error.code === 11000 ? 409 : error.status || 500).json({ message:error.code === 11000 ? '저장 중 다른 수정이 발생했습니다. 입력은 유지됩니다.' : error.status ? error.message : '계보 저장에 실패했습니다. 입력은 유지됩니다.' });
        }
    });
    return router;
}
module.exports = { applyEdit, createRoyalLineageRouter };
