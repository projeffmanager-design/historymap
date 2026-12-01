'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createVersionClient,geometryOf}=require('../public/map-edit-history');
const id='000000000000000000000001',origin='http://local.test';
const response=(data,init={})=>new Response(JSON.stringify(data),{status:200,...init,headers:{'Content-Type':'application/json',...init.headers}});
test('editing pins its original revision despite a newer background read and sends If-Match',async()=>{
 const requests=[],client=createVersionClient({origin,fetch:async(url,init)=>{requests.push({url,init});return response({_id:id,_editRevision:9});}});
 client.track('marker',{_id:id,_editRevision:2},true);await(await client.fetch('/api/castle/'+id)).json();await client.fetch('/api/castle/'+id,{method:'PUT',body:'{}'});assert.equal(requests[1].init.headers.get('If-Match'),'"v2"');
});
test('successful response headers advance this editor and text responses also update the version cache',async()=>{
 const requests=[],client=createVersionClient({origin,fetch:async(url,init)=>{requests.push(init);return response({castle:{_id:id,_editRevision:3}},{headers:{'X-Edit-Revision':'3'}});}});
 client.track('marker',{_id:id,_editRevision:2},true);await(await client.fetch('/api/castle/'+id,{method:'PUT',body:'{}'})).text();assert.equal(client.version('marker',id),3);await client.fetch('/api/castle/'+id,{method:'PUT',body:'{}'});assert.equal(requests[1].headers.get('If-Match'),'"v3"');
});
test('shared boundary payload carries the base version of every member without mutating the caller',async()=>{
 let sent;const client=createVersionClient({origin,fetch:async(_url,options)=>{sent=JSON.parse(options.body);return response({revisions:[{kind:'territory',id,revision:3}]});}});client.track('territory',{_id:id,_editRevision:2},true);const body=JSON.stringify({updates:[{id,geometry:{type:'Polygon'}}]});await(await client.fetch('/api/territories/shared-boundary',{method:'PUT',body})).json();assert.equal(sent.updates[0]._expectedRevision,2);assert.equal(JSON.parse(body).updates[0]._expectedRevision,undefined);assert.equal(client.version('territory',id),3);
});
test('foreign origins and unrelated requests never receive revision headers',async()=>{
 const requests=[],client=createVersionClient({origin,fetch:async(url,options)=>{requests.push(options);return response({});}});client.track('marker',{_id:id,_editRevision:5},true);await client.fetch('https://other.test/api/castle/'+id,{method:'PUT'});await client.fetch('/api/auth/login',{method:'POST'});assert.equal(requests[0].headers,undefined);assert.equal(requests[1].headers,undefined);
});
test('a rejected save preserves the editor base version and exposes the server conflict',async()=>{
 let conflicts=0;const client=createVersionClient({origin,onConflict:()=>conflicts++,fetch:async()=>response({message:'다른 창에서 수정했습니다.'},{status:409})});client.track('marker',{_id:id,_editRevision:2},true);const result=await client.fetch('/api/castle/'+id,{method:'PUT'});assert.equal(result.status,409);assert.match((await result.json()).message,/다른 창/);assert.equal(client.version('marker',id),2);assert.equal(conflicts,1);
});
test('geometry comparison accepts polygon holes, river lines and saved Feature wrappers',()=>{
 const geometry={type:'Polygon',coordinates:[[[0,0],[3,0],[3,3],[0,0]],[[1,1],[2,1],[2,2],[1,1]]]};assert.equal(geometryOf({geometry}),geometry);assert.equal(geometryOf({geojson:{type:'Feature',geometry}}),geometry);assert.equal(geometryOf({geojson:{type:'LineString',coordinates:[[0,0],[1,1]]}}).type,'LineString');
});

test('moved markers can be compared on the same map as point locations',()=>{assert.deepEqual(geometryOf({lat:34,lng:129}),{type:'Point',coordinates:[129,34]});assert.equal(geometryOf({desc:'no coordinates'}),undefined);});
