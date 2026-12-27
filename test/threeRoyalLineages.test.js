const test=require('node:test'),assert=require('node:assert/strict');
const express=require('express');
const lineages=require('../public/goryeo-royal-lineage');
const {convert,parseYear}=require('../scripts/import-royal-lineage-sheets');
const {applyEdit,createRoyalLineageRouter}=require('../lib/royalLineage');
const {appFixture}=require('./helpers/royalLineageApp');
const catalogs={goryeo:require('../public/data/goryeo-royal-lineage.json'),baekje:require('../public/data/baekje-royal-lineage.json'),silla:require('../public/data/silla-royal-lineage.json')};
const headers=['No','왕호','시호·이칭','휘','재위시작','재위종료','재위기간','업적','사건','부','모','배우자','실세','실세파','주변 국가','왕위 계승 관계','출처'];

test('all 31 Baekje and 56 Silla rows preserve the supplied source cells and have valid acyclic family links',()=>{
 for(const [slug,count] of [['baekje',31],['silla',56]]){
  const data=catalogs[slug];assert.equal(data.rulers.length,count);
  const imported=convert({values:[headers,...data.rulers.map(k=>k.source.values)]},slug);
  assert.deepEqual(imported.rulers,data.rulers);
  const byId=new Map(data.rulers.map(k=>[k.id,k]));
  for(const [i,k] of data.rulers.entries()){
   assert.equal(k.id,i+1);assert.ok(k.start<=k.end);assert.ok(data.epochs[k.epoch]);
   assert.equal(k.source.values[7],k.achievement);assert.equal(k.source.values[8],k.event);
   assert.equal(k.source.values[9],k.father);assert.equal(k.source.values[10],k.mother);
   assert.equal(k.source.values[15],k.blood);assert.ok(k.reference.includes('gid='+k.source.gid));
   let parent=k.parent;const seen=new Set([k.id]);while(parent!==null){assert.ok(byId.has(parent));assert.ok(!seen.has(parent));seen.add(parent);parent=byId.get(parent).parent;}
  }
 }
 assert.equal(catalogs.baekje.rulers[0].start,-18);assert.equal(catalogs.silla.rulers[0].start,-57);
 assert.equal(catalogs.baekje.rulers[24].disputed,true);assert.match(catalogs.baekje.rulers[24].father,/동성왕.*곤지/);
 assert.equal(catalogs.silla.rulers[3].parent,null,'a son-in-law is not a paternal child');
 assert.equal(catalogs.silla.rulers[36].parent,null,'maternal descent does not become a paternal edge');
 assert.ok(catalogs.silla.rulers[55].bridge.includes('중간 계대 미상'));
});

test('dynasty routing separates Baekje from Later Baekje and Goguryeo from Wang Goryeo',()=>{
 assert.equal(lineages.getDynasty({name:'백제(百濟)',start:-18,end:660}),'baekje');
 assert.equal(lineages.getDynasty({name:'후백제(後百濟)',start:900,end:936}),null);
 assert.equal(lineages.getDynasty({name:'신라',active_country_phase:{name:'서라벌(徐羅伐) / 사로국(斯盧國)',start_year:-57,end_year:502}}),'silla');
 assert.equal(lineages.getDynasty({name:'고려(高麗)',active_country_phase:{name:'고려(高麗)',start_year:427,end_year:668}}),null);
 assert.equal(lineages.getDynasty({name:'고려(高麗)',active_country_phase:{name:'고려(高麗)',start_year:918,end_year:1392}}),'goryeo');
 assert.equal(lineages.getDynasty({name:'신라',active_country_phase:{name:'조선',start_year:1392,end_year:1897}}),null);
});

test('Saro and Silla scopes retain source ordinals and family ancestry across the name boundary',()=>{
 const data=catalogs.silla;
 const early=lineages.scopedRulers(data,{active_country_phase:{name:'사로국',start_year:-57,end_year:502}});
 const late=lineages.scopedRulers(data,{active_country_phase:{name:'신라',start_year:503,end_year:935}});
 assert.equal(early.length,22);assert.equal(early.at(-1).id,22);assert.equal(late.length,34);assert.equal(late[0].id,23);assert.equal(late.at(-1).id,56);
 assert.ok(lineages.ancestry(data,24).some(name=>name.startsWith('지증왕')));
 assert.ok(lineages.ancestry(data,24).includes('김입종 갈문왕'));
 assert.equal(lineages.scopedRulers(data,{}).length,56);
});

test('BCE and early-AD current ruler badges use numeric reign bounds, while repeated Goryeo reigns keep their gaps',()=>{
 assert.equal(parseYear('기원전 57'),-57);assert.equal(parseYear('28'),28);assert.throws(()=>parseYear('미상'));
 assert.equal(lineages.isCurrentKing(catalogs.baekje.rulers[0],{year:-18}),true);
 assert.equal(lineages.isCurrentKing(catalogs.baekje.rulers[0],{year:28}),true);
 assert.equal(lineages.isCurrentKing(catalogs.baekje.rulers[0],{year:29}),false);
 assert.equal(lineages.isCurrentKing(catalogs.silla.rulers[0],{year:-57}),true);
 assert.equal(lineages.isCurrentKing(catalogs.goryeo.rulers[25],{year:1300}),false);
});

test('Baekje and Silla share links preserve source ruler IDs, BCE years and full-dynasty mode',()=>{
 for(const slug of ['baekje','silla']){
  const data=catalogs[slug],king=data.rulers.at(-1).id;
  const link=lineages.buildShareUrl('http://127.0.0.1:3000/?marker=other&token=secret',{epoch:-2,king,fullDynasty:true},{year:data.rulers[0].start,month:3},slug);
  const shared=lineages.readShareState(new URL(link).search);
  assert.equal(shared.dynasty,slug);assert.equal(shared.king,king);assert.equal(shared.year,data.rulers[0].start);assert.equal(shared.month,3);assert.equal(shared.fullDynasty,true);assert.ok(!link.includes('secret'));
 }
 assert.equal(lineages.readShareState('?lineage=baekje&ruler=32&era=5').king,null);
 assert.equal(lineages.readShareState('?lineage=silla&ruler=56').king,56);
 assert.equal(lineages.readShareState('?lineage=silla&ruler=57').king,null);
});

test('BCE edits and new family links are validated against each dynasty own records',()=>{
 const before=JSON.stringify(catalogs.baekje);
 const changed=applyEdit(catalogs.baekje,{type:'ruler',id:1,values:{start:-19,range:'B.C. 19–28'}});
 assert.equal(changed.rulers[0].start,-19);assert.equal(JSON.stringify(catalogs.baekje),before);
 const changedSilla=applyEdit(catalogs.silla,{type:'ruler',id:56,values:{summary:'관리자 상세 수정'}});
 assert.equal(changedSilla.rulers[55].summary,'관리자 상세 수정');
 assert.throws(()=>applyEdit(catalogs.baekje,{type:'ruler',id:1,values:{parent:56}}));
 assert.throws(()=>applyEdit(catalogs.silla,{type:'ruler',id:1,values:{parent:2}}));
});

test('HTTP editors persist separately by dynasty and revision, keep authorization and preserve source data',async t=>{
 const auth=appFixture(),documents=new Map();
 const collection={async findOne(q){return structuredClone(documents.get(q._id)||null);},async updateOne(q,u,opts){
  const previous=documents.get(q._id);if(previous&&previous.revision!==q.revision){if(opts.upsert)throw Object.assign(Error('conflict'),{code:11000});return {matchedCount:0};}
  documents.set(q._id,{_id:q._id,...structuredClone(u.$set)});return previous?{matchedCount:1}:{upsertedCount:1};
 }};
 const app=express();app.use(express.json());
 for(const dynasty of Object.keys(catalogs))app.use('/api/royal-lineages/'+dynasty,createRoyalLineageRouter({collection,verifyAdmin:auth.verifyAdmin,dynasty}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port+'/api/royal-lineages/';
 async function request(slug,body,role='admin'){
  const response=await fetch(base+slug,{method:body?'PATCH':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth.tokenFor(role)},body:body&&JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 }
 const edit={type:'ruler',id:1,revision:0,values:{mother:'관리자 검증 수정',start:-19}};
 assert.equal((await request('baekje',edit,'guest')).status,403);
 const saved=await request('baekje',edit);assert.equal(saved.status,200);assert.equal(saved.body.revision,1);
 assert.deepEqual(saved.body.data.rulers[0].source,catalogs.baekje.rulers[0].source);
 assert.equal((await request('silla')).body.revision,0);assert.equal((await request('goryeo')).body.revision,0);
 assert.equal((await request('baekje',edit)).status,409);
 const changed=await request('silla',{type:'ruler',id:56,revision:0,values:{summary:'신라 말기 편집'}});assert.equal(changed.status,200);
 assert.equal(documents.size,2);assert.ok(documents.has('royal-lineage:baekje'));assert.ok(documents.has('royal-lineage:silla'));
 assert.equal((await request('baekje')).body.data.rulers[0].mother,'관리자 검증 수정');
 assert.equal((await request('silla')).body.data.rulers[55].summary,'신라 말기 편집');
 assert.equal((await request('goryeo')).body.data.rulers.length,34);
});
