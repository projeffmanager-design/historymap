'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const data=require('../public/data/goryeo-royal-lineage.json');
const lineage=require('../public/goryeo-royal-lineage');

test('all 34 rulers have complete reference details, six eras and acyclic paternal links',()=>{
 assert.equal(data.rulers.length,34);assert.equal(data.epochs.length,6);
 assert.deepEqual(data.rulers.map(k=>k.id),Array.from({length:34},(_,i)=>i+1));
 for(const king of data.rulers){
  assert.ok(king.parent===null||king.parent<king.id);assert.ok(data.epochs[king.epoch]);
  for(const field of ['father','mother','given','posthumous','summary','power','neighbors'])assert.ok(king[field],king.name+' '+field);
  assert.ok(Array.isArray(king.spouses));assert.ok(king.events.length);assert.ok(king.start<=king.end);
 }
 assert.equal(data.rulers[31].disputed,true);
});

test('paternal paths preserve the two different Wang Uk branches and Gongyang collateral generations',()=>{
 assert.deepEqual(lineage.ancestry(data,6).slice(-2),['대종 왕욱','성종']);
 assert.deepEqual(lineage.ancestry(data,8).slice(-2),['안종 왕욱','현종']);
 const path=lineage.ancestry(data,34);
 assert.ok(path.includes('신종'));assert.ok(path.includes('양양공 왕서'));
 assert.deepEqual(path.slice(-3),['순화후 왕유','정원부원군 왕균','공양왕']);
});

test('the Goryeo view follows the selected historical phase rather than the modern merged country',()=>{
 assert.equal(lineage.isGoryeo({name:'고려(高麗)'}),true);
 assert.equal(lineage.isGoryeo({name:'대한민국',active_country_phase:{name:'고려(高麗)'}}),true);
 assert.equal(lineage.isGoryeo({name:'고려(高麗)',active_country_phase:{name:'조선(朝鮮)'}}),false);
 assert.equal(lineage.isGoryeo({name:'고구려(高句麗)'}),false);
});

test('same-named Jeongjong rulers link to their own person records using reign dates',()=>{
 const entries=[{king:{name:'정종',start:1034},sourceRefId:'10'},{king:{name:'정종',start:945},sourceRefId:'3'}];
 assert.equal(lineage.matchKing(data.rulers[2],entries).sourceRefId,'3');
 assert.equal(lineage.matchKing(data.rulers[9],entries).sourceRefId,'10');
 assert.equal(lineage.matchKing(data.rulers[0],[{king:{name:'왕건',start:918},sourceRefId:'1'}]).sourceRefId,'1');
 assert.equal(lineage.matchKing(data.rulers[0],[]),null);
});

test('repeated reigns retain gaps instead of treating every intermediate year as a reign',()=>{
 const chungseon=data.rulers[25],chungsuk=data.rulers[26];
 assert.equal(lineage.isCurrentKing(chungseon,{year:1298}),true);
 assert.equal(lineage.isCurrentKing(chungseon,{year:1300}),false);
 assert.equal(lineage.isCurrentKing(chungseon,{year:1308}),true);
 assert.equal(lineage.isCurrentKing(chungsuk,{year:1331}),false);
 assert.equal(lineage.isCurrentKing(chungsuk,{year:1332}),true);
});

test('a late reference response cannot replace another country after leaving the panel',async()=>{
 let finish;
 const context=vm.createContext({module:{exports:{}},fetch:()=>new Promise(resolve=>{finish=resolve;})});
 vm.runInContext(fs.readFileSync(require.resolve('../public/goryeo-royal-lineage'),'utf8'),context);
 const container={classList:{add(){},remove(){}},textContent:''};
 const pending=context.module.exports.mount(container);
 context.module.exports.destroy(container);container.textContent='다른 국가의 왕 목록';
 finish({ok:true,json:async()=>data});await pending;
 assert.equal(container.textContent,'다른 국가의 왕 목록');
});

test('country panel mounts Goryeo details, keeps person links and exposes editing only to admins',()=>{
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const start=source.indexOf('        function _renderKings('),end=source.indexOf('        function _renderMilitary(',start);
 const mounted=[],opened=[],container={innerHTML:'',querySelectorAll:()=>[]};
 const context=vm.createContext({document:{getElementById:()=>container},window:{GoryeoRoyalLineage:{destroy(){},isGoryeo:lineage.isGoryeo,mount:(el,options)=>mounted.push(options)},heroSystem:{openSidebar:id=>opened.push(id)}},
  currentUser:{role:'admin'},kings:{goryeo:[{_id:'taejo',name:'태조',start:918,end:943}]},getCurrentYearMonth:()=>({year:918,month:7}),_esc:value=>String(value),sanitizeHeroDescriptionHtml:value=>value});
 vm.runInContext(source.slice(start,end),context);
 context._renderKings({_id:'goryeo',name:'고려(高麗)'});
 assert.equal(mounted.length,1);mounted[0].onOpenKing(mounted[0].kings[0]);assert.equal(opened[0],'king:goryeo:taejo');
 assert.equal(mounted[0].isAdmin,true);assert.equal('onFallback' in mounted[0],false);
 assert.equal(mounted[0].initialView,null);assert.deepEqual(lineage.shareView(data,mounted[0].initialView),{epoch:-2,king:null});
 context._renderKings({_id:'other',name:'신라'});assert.equal(mounted.length,1);assert.match(container.innerHTML,/등록된 왕 정보가 없습니다/);
});


test('the map date badge uses recorded transition months as well as the reference year range',()=>{
 const kings=[{king:{name:'경종',start:975,end:981,end_month:6}},{king:{name:'성종',start:981,start_month:7,end:997}}];
 assert.equal(lineage.isCurrentKing(data.rulers[4],{year:981,month:1,kings}),true);
 assert.equal(lineage.isCurrentKing(data.rulers[5],{year:981,month:1,kings}),false);
 assert.equal(lineage.isCurrentKing(data.rulers[4],{year:981,month:8,kings}),false);
 assert.equal(lineage.isCurrentKing(data.rulers[5],{year:981,month:8,kings}),true);
});


test('event input uses readable lines, preserves delimiters in descriptions and rejects incomplete entries',()=>{
 assert.deepEqual(lineage.parseEvents('918 | 고려 건국\n936 | 통일 | 후삼국'),[['918','고려 건국'],['936','통일 | 후삼국']]);
 assert.throws(()=>lineage.parseEvents('연도와 구분자 없는 사건'));
 assert.throws(()=>lineage.parseEvents('918 | '));
});

test('share URLs round trip the current era, ruler and date without unrelated markers or credentials',()=>{
 const url=lineage.buildShareUrl('https://www.koreanmanri.com/?marker=other&person=other&token=private#old',{epoch:1,king:8},{year:1019,month:2});
 assert.equal(url,'https://www.koreanmanri.com/?lineage=goryeo&era=1&ruler=8&year=1019&month=2');
 assert.deepEqual(lineage.readShareState(new URL(url).search),{epoch:1,king:8,year:1019,month:2});
 assert.equal(lineage.buildShareUrl('http://127.0.0.1:3000/',{epoch:-2,king:null}),'http://127.0.0.1:3000/?lineage=goryeo');
 assert.equal(lineage.readShareState('?person=123'),null);
 assert.deepEqual(lineage.readShareState('?lineage=goryeo&era=<script>&ruler=35&year=2026&month=99'),{epoch:-2,king:null,year:981,month:1});
 assert.deepEqual(lineage.readShareState('?lineage=goryeo&era=overview'),{epoch:-1,king:null,year:981,month:1});
});

test('normal country entry accepts an explicit null view and defaults to the complete lineage',()=>{
 assert.deepEqual(lineage.shareView(data,null),{epoch:-2,king:null});
 assert.deepEqual(lineage.shareView(data),{epoch:-2,king:null});
 assert.deepEqual(lineage.shareView(data,{}),{epoch:-2,king:null});
});

test('shared ruler details are visible even when the requested era does not contain that king',()=>{
 assert.deepEqual(lineage.shareView(data,{epoch:0,king:31}),{epoch:5,king:31});
 assert.deepEqual(lineage.shareView(data,{epoch:-1,king:34}),{epoch:5,king:34});
 assert.deepEqual(lineage.shareView(data,{epoch:-2,king:34}),{epoch:-2,king:34});
 assert.deepEqual(lineage.shareView(data,{epoch:100,king:35}),{epoch:-2,king:null});
});

test('opening a shared lineage waits for country initialization, resolves merged Goryeo and opens the kings tab',()=>{
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const start=source.indexOf('        function openGoryeoLineageShareLink()'),end=source.indexOf('        // 공유 URL은',start);
 assert(start>source.indexOf('await initialize();'));
 const opened=[],moved=[],errors=[],month={value:''},modern={_id:'merged',name:'대한민국'},goryeo={...modern,name:'고려(高麗)',active_country_phase:{name:'고려(高麗)'}};
 let fullscreen=false;
 const context=vm.createContext({window:{GoryeoRoyalLineage:lineage,location:{search:'?lineage=goryeo&era=1&ruler=8&year=1019&month=2'}},countries:[modern],monthInput:month,
  getEffectiveCountryInfo:(_country,year)=>year===981?goryeo:modern,getCountryInfoById:()=>goryeo,moveTimelineToYear:year=>moved.push(year),
  showCountryInfoModal:(...args)=>opened.push(args),showToast:message=>errors.push(message),document:{getElementById:id=>id==='country-detail-panel'?{classList:{contains:()=>fullscreen}}:{click:()=>{fullscreen=true;}}}});
 vm.runInContext(source.slice(start,end),context);
 assert.equal(opened.length,1);assert.equal(opened[0][0].name,'고려(高麗)');assert.equal(opened[0][1],'kings');assert.equal(opened[0][2].king,8);assert.deepEqual(moved,[1019]);assert.equal(month.value,2);assert.equal(fullscreen,true);
 context.window.location.search='?marker=123';context.openGoryeoLineageShareLink();assert.equal(opened.length,1);
 context.window.location.search='?lineage=goryeo';context.countries=[];context.openGoryeoLineageShareLink();assert.equal(opened.length,1);assert.equal(errors.length,1);
});
