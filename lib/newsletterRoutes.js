'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { ISSUES, CONTENT } = require('../newsletter_data');

const originalIssues = new Map(ISSUES.map(issue => [issue.slug, issue]));
const maxImageBytes = 2 * 1024 * 1024;

function issueFields(body) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const { date, content } = body || {};
    const time = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN;
    if (!title || title.length > 160 || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date ||
        typeof content !== 'string' || !content.trim() || content.length > 120000) return null;
    return { title, date, content };
}

function registerNewsletterRoutes(app, { connectToDatabase, verifyToken, toObjectId }) {
    const prefix = '/api/newsletter';

    const route = (handler, admin = false) => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const { db, collections } = await connectToDatabase(false);
            if (!db) return res.status(503).json({ message: '발행 저장소에 연결할 수 없습니다.' });
            if (admin) {
                const id = toObjectId(req.user?.userId);
                const user = req.user?.role === 'admin' && id && await collections.users.findOne(
                    { _id: id, role: 'admin' }, { projection: { isGuest: 1, isLocked: 1, isActive: 1 } }
                );
                if (!user || user.isGuest || user.isLocked || user.isActive === false) {
                    return res.status(403).json({ message: '관리자 권한이 필요합니다.' });
                }
            }
            await handler(req, res, db.collection('newsletter_issues'), db.collection('newsletter_images'));
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({ message: '다른 편집에서 먼저 저장했습니다. 작성한 내용을 복사한 뒤 최신호를 다시 열어 주세요.' });
            }
            console.error('[newsletter]', error.message);
            res.status(503).json({ message: '발행 저장소에 연결할 수 없습니다. 잠시 뒤 다시 시도해 주세요.' });
        }
    };

    async function readIssue(issues, slug) {
        const saved = await issues.findOne({ _id: slug });
        if (saved) return saved.deletedAt ? null : saved;
        return originalIssues.has(slug) ? { ...originalIssues.get(slug), content: CONTENT[slug], revision: 0 } : null;
    }

    app.get(prefix, route(async (req, res, issues) => {
        const entries = new Map(originalIssues);
        const rows = await issues.find({}, { projection: { title: 1, date: 1, deletedAt: 1 } })
            .sort({ publishedAt: 1, _id: 1 }).toArray();
        for (const { _id: slug, title, date, deletedAt } of rows) {
            if (deletedAt) entries.delete(slug);
            else entries.set(slug, { slug, title, date });
        }
        const list = [...entries.values()].sort((a, b) => a.date.localeCompare(b.date));
        if (req.query.withContent === '1' && list.length) {
            const latest = list.at(-1);
            const issue = await readIssue(issues, latest.slug);
            return res.json({ issues: list, latestSlug: latest.slug, latestContent: issue?.content || '' });
        }
        res.json(list);
    }));

    app.get(prefix + '/editor', verifyToken, route((req, res) => res.json({ canEdit: true }), true));

    app.get(prefix + '/images/:id', route(async (req, res, issues, images) => {
        if (!/^[a-f0-9]{64}$/.test(req.params.id)) return res.sendStatus(404);
        const image = await images.findOne({ _id: req.params.id });
        if (!image) return res.sendStatus(404);
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.set('X-Content-Type-Options', 'nosniff');
        res.type('image/webp').send(image.data.value());
    }));

    app.post(prefix + '/images', verifyToken, route(async (req, res, issues, images) => {
        const { data } = req.body || {};
        if (typeof data !== 'string' || data.length > Math.ceil(maxImageBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
            return res.status(400).json({ message: '2MB 이하의 사진을 첨부해 주세요.' });
        }
        const buffer = Buffer.from(data, 'base64');
        if (buffer.length < 16 || buffer.length > maxImageBytes || buffer.toString('ascii', 0, 4) !== 'RIFF' ||
            buffer.toString('ascii', 8, 15) !== 'WEBPVP8' || buffer.readUInt32LE(4) !== buffer.length - 8) {
            return res.status(400).json({ message: '사진을 읽을 수 없습니다. 다른 이미지 파일을 선택해 주세요.' });
        }
        const id = createHash('sha256').update(buffer).digest('hex');
        try {
            await images.updateOne({ _id: id }, { $setOnInsert: { data: buffer, createdAt: new Date() } }, { upsert: true });
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
        res.json({ url: prefix + '/images/' + id });
    }, true));

    app.get(prefix + '/:slug', route(async (req, res, issues) => {
        const issue = await readIssue(issues, req.params.slug);
        if (!issue) return res.status(404).send('Not found');
        res.set('X-Newsletter-Revision', String(issue.revision));
        res.type('text/plain').send(issue.content);
    }));

    app.post(prefix, verifyToken, route(async (req, res, issues) => {
        const fields = issueFields(req.body);
        if (!fields) return res.status(400).json({ message: '제목(160자 이하), 발행일, 본문(12만 자 이하)을 확인해 주세요.' });
        const slug = 'newsletter-' + randomUUID();
        await issues.insertOne({ _id: slug, ...fields, revision: 1, publishedAt: new Date(), updatedAt: new Date(), updatedBy: req.user.userId });
        res.status(201).json({ slug });
    }, true));

    async function revise(req, res, issues) {
        const { slug } = req.params;
        const { revision } = req.body || {};
        const fields = req.method === 'DELETE' ? { deletedAt: new Date() } : issueFields(req.body);
        if (!fields || !Number.isSafeInteger(revision) || revision < 0) {
            return res.status(400).json({ message: '제목, 발행일, 본문 또는 편집 버전을 확인해 주세요.' });
        }
        const issue = await readIssue(issues, slug);
        if (!issue) return res.status(404).json({ message: '해당 호를 찾을 수 없습니다.' });
        const changes = { ...fields, updatedAt: new Date(), updatedBy: req.user.userId };
        if (issue.revision === revision) {
            if (revision === 0) {
                await issues.insertOne({ _id: slug, title: issue.title, date: issue.date, content: issue.content, ...changes, revision: 1 });
                return res.json({ slug });
            }
            const result = await issues.updateOne(
                { _id: slug, revision, deletedAt: { $exists: false } },
                { $set: changes, $inc: { revision: 1 } }
            );
            if (result.matchedCount) return res.json({ slug });
        }
        res.status(409).json({ message: '다른 편집에서 먼저 저장했습니다. 작성한 내용을 복사한 뒤 최신호를 다시 열어 주세요.' });
    }

    app.put(prefix + '/:slug', verifyToken, route(revise, true));
    app.delete(prefix + '/:slug', verifyToken, route(revise, true));
}

module.exports = { registerNewsletterRoutes };
