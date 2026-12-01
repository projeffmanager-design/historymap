'use strict';
const vm = require('node:vm'), jwt = require('jsonwebtoken'), { ObjectId } = require('mongodb');
const { appFixture: historyFixture } = require('./mapHistoryApp');
const { polygonPreviewHandler, polygonEditAreaChange } = require('../../lib/territoryPolygonEdit');
const { expectedRevision, revision } = require('../../lib/mapEditHistory');

// Real authentication, preview, save, revision history and read routes; memory-only data.
function appFixture(geometry) {
    const f = historyFixture(), source = f.source;
    const slice = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
    const territory = f.store.add('territory', 3, { name: 'Point-touching islands', name_ko: '접점 섬 경계 검증', geometry, _editRevision: 0 });
    const context = vm.createContext({
        app: f.app, jwt, jwtSecret: 'local-test-signing-key-not-a-production-secret',
        collections: f.store.collections, toObjectId: value => ObjectId.isValid(value) ? new ObjectId(value) : null,
        polygonPreviewHandler, polygonEditAreaChange, mapEditHistory: f.service, expectedRevision,
        setEditVersion: (res, doc) => res.set('X-Edit-Revision', String(revision(doc))),
        territoriesCache: null, territoriesCacheTime: null, _dirtyTerritoryIds: new Set(), _territoryDirty: false,
        rebuildTerritoryTilesIncremental: async () => {}, console: { log() {}, error() {} }
    });
    vm.runInContext(slice('const verifyAdmin =', 'const verifyApprover ='), context);
    vm.runInContext(slice('        function _geometryHasSelfIntersection(', '        // ─── 영토 doc'), context);
    vm.runInContext("app.post('/api/territories/geometry-preview', verifyAdmin, polygonPreviewHandler);", context);
    vm.runInContext(slice("        app.get('/api/territories/:id',", '        // POST: 기존 영토 폴리곤 복제'), context);
    vm.runInContext(slice("        app.put('/api/territories/:id',", '        // POST: 기존 simplify_territory.js'), context);
    return { ...f, territory };
}
module.exports = { appFixture };
