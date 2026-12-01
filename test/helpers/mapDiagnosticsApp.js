'use strict';
const express = require('express'), jwt = require('jsonwebtoken'), vm = require('node:vm'), fs = require('node:fs');
const { store } = require('./memoryCollections');
const { createMapDiagnosticsRouter } = require('../../lib/mapDiagnosticsRoutes');
function appFixture() {
    const fixture = store(), app = express(), secret = 'local-diagnostics-test-key';
    const user = { userId:String(fixture.id(99)), username:'로컬 검증 편집자', role:'admin', isGuest:false };
    app.use(express.json());
    const source = fs.readFileSync(require.resolve('../../server'), 'utf8');
    const start = source.indexOf('const verifyToken ='), end = source.indexOf('const getHeroVoteVoterId =', start);
    const context = vm.createContext({ jwt, jwtSecret:secret, app, collections:fixture.collections,
        createMapDiagnosticsRouter, process:{ env:{ NODE_ENV:'test' } } });
    vm.runInContext(source.slice(start, end), context);
    const mount = source.indexOf("    app.use('/api/map-diagnostics',");
    const mountEnd = source.indexOf('\n', mount);
    vm.runInContext(source.slice(mount, mountEnd), context);
    fixture.add('countries', 9, { name:'검증 국가', color:'#b8a444', start:1, end:2000 });
    fixture.add('castle', 1, { name:'진단 검증 마커', lat:34, lng:129, built_year:1, desc:'상태 진단 확인',
        history:[{ name:'진단 검증 마커', country_id:String(fixture.id(9)), start_year:1, start_month:1, end_year:null, place_type:'normal' }], updatedAt:new Date(), _editRevision:0 });
    const tokenFor = (role='admin') => jwt.sign({ ...user, role, isGuest:role==='guest' }, secret, { expiresIn:'1h' });
    return { ...fixture, app, user, token:tokenFor(), tokenFor };
}
module.exports = { appFixture };
