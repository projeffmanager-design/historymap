'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { once } = require('node:events');
const { appFixture } = require('./helpers/territoryPolygonApp');
const { geometryContainsPoint } = require('../lib/territoryPointContainment');
const original = { type: 'MultiPolygon', coordinates: [
    [[[0, 0], [4, 0], [0, 4], [0, 0]]],
    [[[2, 2], [4, 4], [6, 2], [2, 2]]]
] };
const rectangle = (x, y, size) => ({ type: 'Polygon', coordinates: [
    [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]
] });

test('HTTP preview → save → read preserves touching islands, additions, exclusions and revision history', async t => {
    const f = appFixture(original), server = f.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const base = 'http://127.0.0.1:' + server.address().port, id = String(f.territory._id);
    const request = async (path, method = 'GET', body, token = f.token) => {
        const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body && JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
    };
    const addition = { geometry: original, polygon: rectangle(8, 0, 4), operation: 'add' };
    assert.equal((await request('/api/territories/geometry-preview', 'POST', addition, f.tokenFor('guest'))).status, 403);
    let geometry = original, revision = 0;
    for (const step of [addition, { polygon: rectangle(0.25, 0.25, 0.5), operation: 'subtract' }]) {
        step.geometry = geometry;
        const preview = await request('/api/territories/geometry-preview', 'POST', step);
        assert.equal(preview.status, 200, JSON.stringify(preview.body));
        const saved = await request('/api/territories/' + id, 'PUT', { geometry: preview.body.geometry, geometry_operations: [step], _expectedRevision: revision++ });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        const reloaded = await request('/api/territories/' + id);
        assert.equal(reloaded.status, 200);
        assert.deepEqual(reloaded.body.geometry, preview.body.geometry);
        assert.equal(reloaded.body.boundary_preserve, true);
        assert.equal('geometry_operations' in reloaded.body, false);
        geometry = reloaded.body.geometry;
    }
    assert.equal(geometryContainsPoint(geometry, 1, 1), true);
    assert.equal(geometryContainsPoint(geometry, 4, 3), true);
    assert.equal(geometryContainsPoint(geometry, 9, 1), true);
    assert.equal(geometryContainsPoint(geometry, 0.5, 0.5), false);
    assert.equal(f.store.data.map_edit_revisions.length, 2);
    assert.deepEqual(f.store.data.map_edit_revisions[0].before.geometry, original);
    assert.equal(f.store.data.territories[0]._editRevision, 2);
});
