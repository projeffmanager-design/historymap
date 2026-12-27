'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const navigation = require('../public/royal-lineage-navigation');
const saro = {_id:'saro',name:'서라벌 / 사로국',start_year:-57,start_month:1,end_year:502,end_month:12};
const silla = {_id:'silla',name:'신라',start_year:503,start_month:1,end_year:935,end_month:12};
const country = {_id:'merged-silla',name:'신라(新羅)',history:[silla,saro]};
const current = phase => ({...country,name:phase.name,active_country_phase:phase});

test('Saro has a next-name link to Silla; Silla has a return link with the same country ID',()=>{
 const a = navigation.getTargets(current(saro),country);
 assert.equal(a.previous,null);
 assert.equal(a.next.countryId,'merged-silla');
 assert.equal(a.next.name,'신라');
 assert.equal(a.next.year,503);
 assert.equal(a.next.month,1);
 const b = navigation.getTargets(current(silla),country);
 assert.equal(b.next,null);
 assert.equal(b.previous.name,'서라벌 / 사로국');
 assert.equal(b.previous.year,-57);
});

test('same-named Go and Wang phases are identified by ID and period, not by 高麗 alone',()=>{
 const go = {_id:'go',name:'고려(高麗)',start_year:427,end_year:668};
 const wang = {_id:'wang',name:'고려(高麗)',start_year:918,end_year:1392};
 const merged = {_id:{$oid:'merged'},history:[wang,go]};
 assert.equal(navigation.getTargets({active_country_phase:go},merged).next.year,918);
 assert.equal(navigation.getTargets({active_country_phase:wang},merged).previous.year,427);
 assert.equal(navigation.getTargets({active_country_phase:{...wang,_id:undefined}},merged).previous.year,427);
 assert.equal(navigation.getTargets({active_country_phase:go},merged).next.countryId,'merged');
});

test('month boundaries, BCE dates and legacy year fields work; missing starts are not treated as year zero',()=>{
 const before = {name:'이전',start:-2,start_month:12,end:0,end_month:5};
 const after = {name:'이후',start:0,start_month:6,end:null};
 const merged = {history:[{name:'시기 미상',start_year:''},after,before]};
 assert.equal(navigation.getTargets({},merged,{year:0,month:5}).next.month,6);
 assert.equal(navigation.getTargets({},merged,{year:0,month:6}).previous.year,-2);
 assert.equal(navigation.getTargets({},merged,{year:-3,month:1}).next.year,-2);
 assert.equal(navigation.getTargets({active_country_phase:{name:'다른 국호',start_year:100}},merged).next,null);
 assert.deepEqual(navigation.getTargets({},{}),{previous:null,next:null});
});

function documentFixture(){
 const document = {createElement:() => element()};
 function element(){return {ownerDocument:document,dataset:{},children:[],handlers:{},hidden:false,
  append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},
  setAttribute(key,value){this[key]=value;},addEventListener(type,handler){this.handlers[type]=handler;}};}
 return {document,element};
}

test('controls render readable names, accessible labels and clear stale navigation for a single-name country',()=>{
 const {element} = documentFixture(),host=element(),selected=[];
 navigation.render(host,current(saro),country,{onSelect:target=>selected.push(target)});
 assert.equal(host.hidden,false);
 const button=host.children[0].children[0];
 assert.equal(button.type,'button');
 assert.equal(button.dataset.direction,'next');
 assert.equal(button.children[0].textContent,'다음 국호');
 assert.equal(button.children[1].textContent,'신라 →');
 assert.equal(button['aria-label'],'다음 국호 신라 왕계보 보기');
 button.handlers.click();assert.equal(selected[0].year,503);
 navigation.render(host,{name:'단일 국가'},{history:[]});
 assert.equal(host.hidden,true);assert.equal(host.children.length,0);
});

test('the real country-panel handler switches year/month, keeps the kings tab and resets scroll in both directions',()=>{
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const start=source.indexOf('        function _renderKingsPhaseNavigation('),end=source.indexOf('        function _renderKings(',start);
 const {document,element} = documentFixture(),top=element(),bottom=element(),body={scrollTop:999};
 document.getElementById=id=>id==='cdp-kings-phase-nav-top'?top:bottom;
 const monthInput={value:4},moved=[],opened=[],state={year:157,month:4};
 let context;
 context=vm.createContext({window:{RoyalLineageNavigation:navigation},document,countries:[country],monthInput,
  panel:{querySelector:()=>body},getCurrentYearMonth:()=>state,
  moveTimelineToYear:year=>{moved.push([year,Number(monthInput.value)]);state.year=year;state.month=Number(monthInput.value);},
  getCountryInfoById:(id,year,month)=>{assert.equal(id,country._id);assert.equal(month,1);return current(year===503?silla:saro);},
  showCountryInfoModal:(info,tab)=>{opened.push([info,tab]);context._renderKingsPhaseNavigation(info);}});
 vm.runInContext(source.slice(start,end),context);
 context._renderKingsPhaseNavigation(current(saro));
 assert.equal(top.children[0].children[0].dataset.direction,'next');
 bottom.children[0].children[0].handlers.click();
 assert.deepEqual(moved[0],[503,1]);assert.equal(opened[0][1],'kings');assert.equal(opened[0][0].active_country_phase._id,'silla');
 assert.equal(body.scrollTop,0);
 assert.equal(top.children[0].children[0].dataset.direction,'previous');
 top.children[0].children[0].handlers.click();
 assert.deepEqual(moved[1],[-57,1]);assert.equal(opened[1][1],'kings');assert.equal(opened[1][0].active_country_phase._id,'saro');
});

test('fallback controls surround the asynchronous family tree and its mount receives the shared navigation renderer',()=>{
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.match(html,/<div id="cdp-kings-phase-nav-top" hidden><\/div>\s*<div id="cdp-kings-list"><\/div>\s*<div id="cdp-kings-phase-nav-bottom" hidden><\/div>/);
 assert.ok(html.indexOf('/public/royal-lineage-navigation.js')<html.indexOf('/public/assets/generated/map-scripts.2b9385b0203b.js'));
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const modal=source.slice(source.indexOf('        function showCountryInfoModal('));
 assert.ok(modal.indexOf('_renderKingsPhaseNavigation(cInfo);')<modal.indexOf('_renderKings(cInfo, initialKingsView, renderLineageNavigation);'));
});


test('gaps retain the nearest previous and next records, including the April 1919 start month',()=>{
 const empire={_id:'empire',name:'대한제국',start_year:1897,start_month:10,end_year:1910,end_month:8};
 const republic={_id:'republic',name:'대한민국',start_year:1919,start_month:4};
 const merged={_id:'merged',history:[empire,republic]};
 const targets=navigation.getTargets({_countryPhaseMissing:true},merged,{year:1919,month:3});
 assert.equal(targets.previous.name,'대한제국');assert.equal(targets.next.name,'대한민국');
 assert.equal(targets.next.year,1919);assert.equal(targets.next.month,4);assert.equal(targets.next.countryId,'merged');
});

test('only recorded succession links produce other-country buttons and phase IDs scope the successor',()=>{
 const first={_id:'first',name:'이전 국호',start_year:1,end_year:99};
 const last={_id:'last',name:'이후 국호',start_year:100,end_year:199};
 const parent={_id:'parent',history:[first,last]};
 const child={_id:'child',name:'계승 왕조',start:200,predecessor_relations:[{predecessor_country_id:'parent',predecessor_phase_id:'last',relation_type:'continuation',year:200}]};
 const unrelated=['vassal','conquest','trade','alliance'].map((relation_type,i)=>({_id:'other'+i,name:relation_type,start:200,predecessor_relations:[{predecessor_country_id:'parent',relation_type,year:200}]}));
 const targets=navigation.getTargets({active_country_phase:last},parent,{},[parent,child,...unrelated]);
 assert.equal(targets.next.name,'계승 왕조');assert.equal(targets.next.countryId,'child');assert.equal(targets.next.kind,'dynasty');
 assert.equal(targets.nextChoices,undefined);
 const ancient=navigation.getTargets({active_country_phase:first},parent,{},[parent,child]);
 assert.equal(ancient.next.countryId,'parent');assert.equal(ancient.next.name,'이후 국호');
 const foreign={_id:'foreign',name:'외부 선행국',start:50};
 parent.predecessor_relations=[{predecessor_country_id:'foreign',relation_type:'merge',year:150}];
 assert.equal(navigation.getTargets({active_country_phase:first},parent,{},[parent,foreign]).previous,null);
});

test('single-phase countries keep the manual picker; it lists actual ruler periods without inventing a next dynasty',()=>{
 const baekje={_id:'baekje',name:'백제',start:-18,end:660};
 const destinations=navigation.getDestinations([baekje,country,{_id:'empty',name:'왕 미등록',start:1}],{
  baekje:[{start:-18,end:28}], 'merged-silla':[{start:-57,end:4},{start:514,end:540}]
 });
 assert.deepEqual(destinations.map(target=>target.name),['서라벌 / 사로국','백제','신라']);
 const {element}=documentFixture(),host=element(),selected=[];
 navigation.render(host,baekje,baekje,{destinations,onSelect:target=>selected.push(target)});
 assert.equal(host.hidden,false);assert.equal(navigation.getTargets(baekje,baekje).next,null);
 const label=host.children[0].children[0],select=label.children[1];
 assert.equal(select['aria-label'],'다른 왕조 계보 선택');
 select.value='2';select.handlers.change();assert.equal(selected[0].countryId,'merged-silla');assert.equal(selected[0].year,503);
 select.value='';select.handlers.change();assert.equal(selected.length,1);
 const scoped=navigation.getDestinations([country],{'merged-silla':[{start:514,end:540}]});
 assert.equal(scoped.length,1);assert.equal(scoped[0].name,'신라');
});

test('the actual panel handler honors the destination country ID for explicit succession',()=>{
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const start=source.indexOf('        function _renderKingsPhaseNavigation('),end=source.indexOf('        function _renderKings(',start);
 const parent={_id:'parent',name:'선행국',start:1,end:199};
 const child={_id:'child',name:'계승국',start:200,predecessor_relations:[{predecessor_country_id:'parent',relation_type:'continuation',year:200}]};
 const {document,element}=documentFixture(),hosts={'cdp-kings-phase-nav-top':element(),'cdp-kings-phase-nav-bottom':element()},monthInput={value:8},opened=[],moved=[];
 document.getElementById=id=>hosts[id];
 const context=vm.createContext({window:{RoyalLineageNavigation:navigation},document,countries:[parent,child],monthInput,
  panel:{querySelector:()=>({scrollTop:900})},getCurrentYearMonth:()=>({year:100,month:8}),
  moveTimelineToYear:year=>moved.push([year,Number(monthInput.value)]),
  getCountryInfoById:(id,year,month)=>{assert.equal(id,'child');assert.equal(year,200);assert.equal(month,1);return child;},
  showCountryInfoModal:(info,tab)=>opened.push([info,tab])});
 vm.runInContext(source.slice(start,end),context);context._renderKingsPhaseNavigation(parent);
 hosts['cdp-kings-phase-nav-top'].children[0].children[0].handlers.click();
 assert.deepEqual(moved,[[200,1]]);assert.equal(opened[0][0],child);assert.equal(opened[0][1],'kings');
});
