'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,id}=require('./helpers/mapHistoryStore');
const {expectedRevision,revision}=require('../lib/mapEditHistory');
const admin={role:'admin',userId:String(id(99)),username:'역사 편집자'};
const change=(kind,n,expected,fields)=>({kind,id:String(id(n)),expected,update:{$set:fields}});
const polygon=()=>({type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,1],[0,0]]]});
test('a first edit records the original and new state, actor and monotonically increasing version',async()=>{
 const f=fixture();f.add('marker',1,{desc:'원본',country_id:id(9)});const saved=await f.service.update([change('marker',1,0,{desc:'수정',photo:'https://example.test/map.png'})],admin);
 assert.equal(saved.documents[0].document._editRevision,1);const row=f.data.map_edit_revisions[0];assert.equal(row.before.desc,'원본');assert.equal(row.after.desc,'수정');assert.equal(String(row.before.country_id),String(id(9)));assert.equal(row.actor.name,admin.username);assert.ok(row.createdAt instanceof Date);
 const listed=await f.service.list('marker',String(id(1)));assert.equal(listed.currentRevision,1);assert.equal('before'in listed.items[0],false);assert.equal('after'in listed.items[0],false);
});
test('two editors with the same base version cannot overwrite each other',async()=>{
 const f=fixture();f.add('drawing',1,{geojson:polygon()});const result=await Promise.allSettled([f.service.update([change('drawing',1,0,{name:'A'})],admin),f.service.update([change('drawing',1,0,{name:'B'})],admin)]);
 assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(result.find(r=>r.status==='rejected').reason.status,409);assert.equal(f.data.drawings[0]._editRevision,1);assert.equal(f.data.map_edit_revisions.length,1);
});
test('failure to persist the audit history rolls back the actual object write',async()=>{
 const f=fixture();f.add('natural',1,{name:'old river'});f.control.failHistory=true;await assert.rejects(f.service.update([change('natural',1,0,{name:'new river'})],admin),/history unavailable/);assert.equal(f.data.naturalFeatures[0].name,'old river');assert.equal(revision(f.data.naturalFeatures[0]),0);assert.equal(f.data.map_edit_revisions.length,0);
});
test('restoration appends a new revision, preserves provenance and supports redo',async()=>{
 const f=fixture();f.add('marker',1,{desc:'old',country_id:id(9),createdBy:'기여자',privateAdminField:'keep'});await f.service.update([change('marker',1,0,{desc:'new',photo:'https://example.test/map.png'})],admin);const row=f.data.map_edit_revisions[0],detail=await f.service.detail('marker',String(id(1)),String(row._id));
 await f.service.restore('marker',String(id(1)),String(row._id),{side:'before',expected:detail.current},admin);
 assert.equal(f.data.castle[0].desc,'old');assert.equal('photo'in f.data.castle[0],false);assert.equal(f.data.castle[0].privateAdminField,'keep');assert.equal(f.data.castle[0].createdBy,'기여자');assert.equal(String(f.data.castle[0].country_id),String(id(9)));assert.equal(f.data.castle[0]._editRevision,2);assert.equal(f.data.map_edit_revisions[1].action,'restore');
 const second=await f.service.detail('marker',String(id(1)),String(row._id));await f.service.restore('marker',String(id(1)),String(row._id),{side:'after',expected:second.current},admin);assert.equal(f.data.castle[0].desc,'new');assert.equal(f.data.castle[0]._editRevision,3);
});
test('shared border restoration requires every member and restores the group atomically',async()=>{
 const f=fixture();f.add('territory',1,{geometry:polygon(),population_series:[1,2]});f.add('territory',2,{geometry:polygon()});const edited=polygon();edited.coordinates[0][1]=[1.1,0];await f.service.update([change('territory',1,0,{geometry:edited}),change('territory',2,0,{geometry:edited})],admin);const row=f.data.map_edit_revisions[0],detail=await f.service.detail('territory',String(id(1)),String(row._id));assert.equal(detail.current.length,2);
 await assert.rejects(f.service.restore('territory',String(id(1)),String(row._id),{side:'before',expected:detail.current.slice(0,1)},admin),e=>e.status===409);assert.equal(f.data.territories[0]._editRevision,1);
 await f.service.restore('territory',String(id(1)),String(row._id),{side:'before',expected:detail.current},admin);assert.deepEqual(f.data.territories[0].geometry,polygon());assert.deepEqual(f.data.territories[1].geometry,polygon());assert.deepEqual(f.data.territories[0].population_series,[1,2]);assert.equal(f.data.map_edit_revisions.length,4);
});
test('a late neighbor edit rejects a shared restore without changing any member',async()=>{
 const f=fixture();f.add('territory',1,{geometry:polygon()});f.add('territory',2,{geometry:polygon()});await f.service.update([change('territory',1,0,{hidden:true}),change('territory',2,0,{hidden:true})],admin);const row=f.data.map_edit_revisions[0],detail=await f.service.detail('territory',String(id(1)),String(row._id));await f.service.update([change('territory',2,1,{name:'new neighbor name'})],admin);
 await assert.rejects(f.service.restore('territory',String(id(1)),String(row._id),{side:'before',expected:detail.current},admin),e=>e.status===409);assert.equal(f.data.territories[0].hidden,true);assert.equal(f.data.territories[1].name,'new neighbor name');assert.equal(f.data.map_edit_revisions.length,3);
});
test('history identity, permissions and obsolete clients cannot bypass write protection',async()=>{
 const f=fixture();f.add('marker',1);f.add('marker',2);await f.service.update([change('marker',1,undefined,{name:'first'})],admin);const row=f.data.map_edit_revisions[0];
 await assert.rejects(f.service.update([change('marker',1,undefined,{name:'blind overwrite'})],admin),e=>e.status===428);
 await assert.rejects(f.service.detail('marker',String(id(2)),String(row._id)),e=>e.status===404);
 await assert.rejects(f.service.restore('marker',String(id(1)),String(row._id),{side:'before',expected:[]},{role:'user'}),e=>e.status===403);
 assert.equal(f.data.castle[0].name,'first');
});
test('revision metadata is server-owned and missing/invalid targets never partially write',async()=>{
 const f=fixture();f.add('marker',1);await f.service.update([change('marker',1,0,{_editRevision:900,_expectedRevision:500,name:'safe'})],admin);assert.equal(f.data.castle[0]._editRevision,1);assert.equal('_expectedRevision'in f.data.castle[0],false);
 await assert.rejects(f.service.update([change('marker',1,1,{name:'would change'}),change('marker',2,0,{name:'missing'})],admin),e=>e.status===404);assert.equal(f.data.castle[0].name,'safe');assert.equal(f.data.map_edit_revisions.length,1);
 assert.equal(expectedRevision({headers:{'if-match':'"v12"'}}),12);assert.throws(()=>expectedRevision({body:{_editRevision:'*'}}),e=>e.status===400);
});
