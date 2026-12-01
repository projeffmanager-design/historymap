'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { appFixture } = require('./helpers/mapDiagnosticsApp');
test('standalone diagnostics retain authentication, retired research routes return 404 and stored research remains intact', async () => {
    const f = appFixture();
    f.add('research_evidence', 21, { title:'이전에 저장한 근거' });
    f.add('research_workspaces', 22, { notes:'이전에 저장한 연구 내용' });
    const before = JSON.stringify({ evidence:f.data.research_evidence, workspaces:f.data.research_workspaces });
    const server = f.app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
        assert.equal((await fetch(base + '/api/map-diagnostics')).status, 401);
        assert.equal((await fetch(base + '/api/map-diagnostics', { headers:{ Authorization:'Bearer ' + f.tokenFor('guest') } })).status, 403);
        const response = await fetch(base + '/api/map-diagnostics', { headers:{ Authorization:'Bearer ' + f.token } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        const status = await response.json();
        assert.equal(status.edition, 'map-diagnostics-20261201-1');
        assert.equal(status.data.marker.revision, 0);
        for (const path of ['quality', 'evidence', 'hypotheses', 'workspaces', 'shared/' + 'a'.repeat(64)]) {
            for (const method of ['GET', 'POST']) assert.equal((await fetch(base + '/api/research/' + path,
                { method, headers:{ Authorization:'Bearer ' + f.token } })).status, 404);
        }
        assert.equal(JSON.stringify({ evidence:f.data.research_evidence, workspaces:f.data.research_workspaces }), before);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});
