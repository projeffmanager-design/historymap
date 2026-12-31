'use strict';

const { randomUUID } = require('node:crypto');
const multer = require('multer');
const { defaults, triggers, targets, fromLegacy, upgradeScript, version, promotionRoles } = require('../public/assets/seoyeon-dialogues');
const { promotionRanks } = require('../public/assets/historian-ranks');
const promotionRankIds = new Set([...promotionRanks.map(rank => rank.id), ...Object.keys(promotionRoles)]);
const settingId = 'seoyeon-map-dialogues';
const imagePrefix = 'seoyeon-portrait:';
const voicePrefix = 'seoyeon-voice:';
const maxMediaSize = 3 * 1024 * 1024;
const fileUpload = multer({ limits: { fileSize: maxMediaSize, files: 1, fields: 0 } });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validPortrait = value => value === '' || value === 'builtin' || (typeof value === 'string' && uuid.test(value));
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';

function normalizeScript(input) {
    if (!validPortrait(input?.portrait) || !Array.isArray(input?.flows) || input.flows.length > 20) return null;
    const ids = new Set();
    const usedTriggers = new Set();
    const flows = [];
    for (const flow of input.flows) {
        const name = text(flow?.name, 70);
        const trigger = flow?.trigger;
        const promotionRank = trigger === 'promotion' ? flow.promotionRank ?? '' : '';
        const triggerKey = trigger === 'promotion' ? `promotion:${promotionRank}` : trigger;
        if (!name || typeof flow.id !== 'string' || !(Object.hasOwn(triggers, flow.id) || uuid.test(flow.id))
            || ids.has(flow.id) || typeof trigger !== 'string' || !Object.hasOwn(triggers, trigger)
            || (trigger !== 'manual' && usedTriggers.has(triggerKey))
            || (promotionRank !== '' && !promotionRankIds.has(promotionRank)) || !validPortrait(flow.portrait)
            || !Array.isArray(flow.steps) || !flow.steps.length || flow.steps.length > 20) return null;
        ids.add(flow.id);
        usedTriggers.add(triggerKey);

        const steps = [];
        for (const step of flow.steps) {
            const title = text(step?.title, 90);
            const message = text(step?.message, 600);
            const voice = step?.voice ?? '';
            if (!title || !message || (voice !== '' && (typeof voice !== 'string' || !uuid.test(voice))) || !validPortrait(step.portrait) || typeof step.target !== 'string'
                || !Object.hasOwn(targets, step.target) || !['dialogue', 'department'].includes(step.kind)
                || (['guest', 'promotion'].includes(trigger) && step.kind === 'department')) return null;
            steps.push({ title, message, target: step.target, kind: step.kind, portrait: step.portrait, voice });
        }
        flows.push({ id: flow.id, name, trigger, portrait: flow.portrait, steps,
            ...(trigger === 'promotion' ? { promotionRank } : {}) });
    }
    return { portrait: input.portrait || 'builtin', version: [2, 3, 4, version].includes(input.version) ? input.version : undefined, flows };
}

function imageType(buffer) {
    if (buffer.length < 24) return null;
    if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        && buffer.toString('ascii', 12, 16) === 'IHDR') return 'image/png';
    if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255 && buffer.at(-2) === 255 && buffer.at(-1) === 217) return 'image/jpeg';
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP'
        && ['VP8 ', 'VP8L', 'VP8X'].includes(buffer.toString('ascii', 12, 16))
        && buffer.readUInt32LE(4) === buffer.length - 8) return 'image/webp';
    return null;
}

function voiceType(buffer) {
    if (buffer.length < 24) return null;
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
    if (buffer.toString('ascii', 0, 3) === 'ID3'
        || (buffer[0] === 255 && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x06) !== 0)) return 'audio/mpeg';
    const header = buffer.subarray(0, 128);
    if (buffer.toString('ascii', 0, 4) === 'OggS'
        && (header.includes('OpusHead') || header.includes('vorbis'))) return 'audio/ogg';
    return null;
}

function registerMedia(app, settings, verifyAdmin, { route, kind, prefix, field, detectType, format }) {
    const upload = fileUpload.single(field);
    app.get(`/api/admin/${route}`, verifyAdmin, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const files = await settings().find({ kind }, { projection: { name: 1, createdAt: 1 } }).sort({ createdAt: -1 }).toArray();
            res.json(files.map(item => ({ id: item._id.slice(prefix.length), name: item.name })));
        } catch {
            res.status(503).json({ message: '등록된 파일 목록을 불러오지 못했습니다.' });
        }
    });

    app.post(`/api/admin/${route}`, verifyAdmin, (req, res, next) => {
        upload(req, res, error => {
            if (error) return res.status(400).json({ message: `3MB 이하의 ${format} 파일 한 개를 올려 주세요.` });
            next();
        });
    }, async (req, res) => {
        const file = req.file;
        const mime = file && detectType(file.buffer);
        if (!mime) return res.status(400).json({ message: `${format} 파일을 확인해 주세요.` });
        const id = randomUUID();
        const name = file.originalname.slice(0, 120);
        try {
            await settings().insertOne({ _id: prefix + id, kind, name, mime, file: file.buffer, createdAt: new Date() });
            res.status(201).json({ id, name });
        } catch {
            res.status(503).json({ message: '파일을 등록하지 못했습니다.' });
        }
    });

    app.get(`/api/${route}/:id`, async (req, res) => {
        if (!uuid.test(req.params.id)) return res.sendStatus(404);
        try {
            const asset = await settings().findOne({ _id: prefix + req.params.id, kind });
            if (!asset) return res.sendStatus(404);
            res.set({ 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
            res.type(asset.mime).send(Buffer.isBuffer(asset.file) ? asset.file : Buffer.from(asset.file.value()));
        } catch {
            res.sendStatus(503);
        }
    });
}

function registerSeoyeonDialogues(app, collections, verifyAdmin) {
    // db.js fills the collection handles during server setup.
    const settings = () => collections.siteSettings;
    registerMedia(app, settings, verifyAdmin, {
        route: 'seoyeon-portraits', kind: 'seoyeon-portrait', prefix: imagePrefix,
        field: 'portrait', detectType: imageType, format: 'PNG, WebP, JPG'
    });
    registerMedia(app, settings, verifyAdmin, {
        route: 'seoyeon-voices', kind: 'seoyeon-voice', prefix: voicePrefix,
        field: 'voice', detectType: voiceType, format: 'MP3, WAV, OGG'
    });
    app.get('/api/seoyeon-dialogues', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const saved = await collections.siteSettings.findOne({ _id: settingId });
            const clean = normalizeScript(saved?.script);
            const script = clean ? upgradeScript(clean) : fromLegacy(saved?.dialogues);
            const dialogues = Object.fromEntries(Object.entries(defaults).map(([key, original]) =>
                [key, script.flows.find(flow => flow.trigger === key)?.steps || original]));
            res.json({ script, dialogues, revision: saved?.revision ?? 0 });
        } catch (error) {
            console.error('[왕서연 대사 조회]', error.message);
            res.status(503).json({ message: '대사를 불러오지 못했습니다.' });
        }
    });

    app.put('/api/admin/seoyeon-dialogues', verifyAdmin, async (req, res) => {
        const revision = req.body?.revision;
        const script = normalizeScript(req.body?.script);
        if (!Number.isSafeInteger(revision) || revision < 0 || !script) {
            return res.status(400).json({ message: '안내 이름과 대사를 확인하고 같은 시작 조건과 직급 조합은 한 안내에만 지정해 주세요.' });
        }
        try {
            const refs = new Set([script.portrait, ...script.flows.flatMap(flow => [flow.portrait, ...flow.steps.map(step => step.portrait)])].filter(id => uuid.test(id)));
            if (refs.size && await collections.siteSettings.countDocuments({
                kind: 'seoyeon-portrait', _id: { $in: [...refs].map(id => imagePrefix + id) }
            }) !== refs.size) return res.status(400).json({ message: '등록된 왕서연 그림을 선택해 주세요.' });

            const voices = new Set(script.flows.flatMap(flow => flow.steps.map(step => step.voice)).filter(Boolean));
            if (voices.size && await collections.siteSettings.countDocuments({
                kind: 'seoyeon-voice', _id: { $in: [...voices].map(id => voicePrefix + id) }
            }) !== voices.size) return res.status(400).json({ message: '등록된 대사 음성을 선택해 주세요.' });

            const result = await collections.siteSettings.updateOne({ _id: settingId, revision },
                { $set: { script, updatedAt: new Date() }, $inc: { revision: 1 } }, { upsert: revision === 0 });
            if (result.matchedCount || result.upsertedCount) return res.json({ revision: revision + 1 });
        } catch (error) {
            if (error.code !== 11000) {
                console.error('[왕서연 대사 저장]', error.message);
                return res.status(503).json({ message: '대사를 저장하지 못했습니다.' });
            }
        }
        res.status(409).json({ message: '다른 관리자 화면에서 대사가 갱신되었습니다. 입력 내용을 복사한 뒤 다시 불러와 주세요.' });
    });
}

module.exports = { registerSeoyeonDialogues };
