'use strict';
const express = require('express');
const { createMapDiagnostics } = require('./mapDiagnostics');

function createMapDiagnosticsRouter({ collections, verifyToken, runtime = {} }) {
    const router = express.Router();
    const diagnostics = createMapDiagnostics({ collections, runtime });
    router.get('/', verifyToken, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (req.user?.isGuest || !['admin', 'superuser', '사관', '정사관', '수사관'].includes(req.user?.role)) {
            return res.status(403).json({ message: '지도 상태 진단을 볼 권한이 필요합니다.' });
        }
        try {
            res.json(await diagnostics.read());
        } catch (_) {
            res.status(500).json({ message: '지도 상태를 불러오지 못했습니다. 다시 시도해 주세요.' });
        }
    });
    return router;
}
module.exports = { createMapDiagnosticsRouter };
