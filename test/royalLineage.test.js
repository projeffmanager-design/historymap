'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{once}=require('node:events');
const defaults=require('../public/data/goryeo-royal-lineage.json'),{applyEdit,createRoyalLineageRouter}=require('../lib/royalLineage');
const {appFixture}=require('./helpers/royalLineageApp');
const edit=(type,id,values,revision=0)=>({type,id,values,revision});

test('editing a ruler changes chosen fields while preserving every other king, family link and era',()=>{
 const before=JSON.stringify(defaults),result=applyEdit(defaults,edit('ruler',1,{summary:'수정한 건국 설명',spouses:['신혜왕후 유씨'],events:[['918','고려 건국']]}));
 assert.equal(result.rulers[0].summary,'수정한 건국 설명');assert.deepEqual(result.rulers.slice(1),defaults.rulers.slice(1));assert.deepEqual(result.epochs,defaults.epochs);assert.equal(JSON.stringify(defaults),before);
 const era=applyEdit(defaults,edit('epoch',0,{title:'새로운 건국 시대 제목',transition:'시대 설명'}));assert.equal(era.epochs[0].title,'새로운 건국 시대 제목');assert.deepEqual(era.rulers,defaults.rulers);
});

test('invalid family cycles, dates, links, oversized fields and unknown fields cannot be saved',()=>{
 for(const values of [{parent:4},{start:9999,end:918},{reference:'javascript:alert(1)'},{summary:'x'.repeat(6001)},{id:35},{name:''},{events:[['918']]},{spouses:'왕비'},{disputed:'true'},{epoch:6}])assert.throws(()=>applyEdit(defaults,edit('ruler',1,values)));
 assert.throws(()=>applyEdit(defaults,edit('epoch',0,{label:''})));
});

test('HTTP admin edit persists across reload and router recreation; public users cannot write',async t=>{
 const f=appFixture(),server=f.app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const url='http://127.0.0.1:'+server.address().port+'/api/royal-lineages/goryeo';
 const request=async(body,role='admin')=>{const res=await fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json',...(role?{Authorization:'Bearer '+f.tokenFor(role)}:{})},body:JSON.stringify(body)});return{status:res.status,body:await res.json()};};
 const read=await fetch(url);assert.equal(read.headers.get('cache-control'),'no-store');const initial=await read.json();assert.equal(initial.revision,0);assert.equal(initial.data.rulers.length,34);assert.equal(f.state.document,null);
 const unchanged=await request(edit('ruler',6,{}));assert.equal(unchanged.status,200);assert.equal(unchanged.body.revision,0);assert.equal(f.state.document,null);
 const patch=edit('ruler',1,{summary:'저장·재조회 검증 설명'});
 assert.equal((await request(patch,null)).status,401);
 for(const role of ['user','guest','사관'])assert.equal((await request(patch,role)).status,403);
 assert.equal(f.state.document,null);
 const saved=await request(patch);assert.equal(saved.status,200);assert.equal(saved.body.revision,1);
 const reload=await(await fetch(url)).json();assert.equal(reload.data.rulers[0].summary,patch.values.summary);assert.equal(reload.revision,1);
 assert.equal(f.state.document.updatedBy.name,'계보 검증 관리자');
 assert.equal((await request(edit('ruler',1,{summary:'뒤늦은 수정'},0))).status,409);
 assert.equal((await request(edit('ruler',1,{parent:4},1))).status,400);
 const era=await request(edit('epoch',0,{title:'관리자가 수정한 시대 제목'},1),'superuser');assert.equal(era.status,200);assert.equal(era.body.revision,2);
 f.app.use('/reopened',createRoyalLineageRouter({collection:f.collection,verifyAdmin:f.verifyAdmin}));
 const reopened=await(await fetch(url.replace('/api/royal-lineages/goryeo','/reopened'))).json();assert.equal(reopened.revision,2);assert.equal(reopened.data.epochs[0].title,'관리자가 수정한 시대 제목');
 f.state.failSave=true;const failed=await request(edit('ruler',2,{summary:'실패하는 저장'},2));assert.equal(failed.status,500);assert.equal(f.state.document.revision,2);
 assert.notEqual(f.state.document.data.rulers[1].summary,'실패하는 저장');
});
