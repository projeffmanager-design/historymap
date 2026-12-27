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
 assert.equal(navigation.getTargets({},merged,{year:-3,month:1}).next,null);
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

test('both controls live outside the asynchronous Goryeo content and are refreshed on every country-panel opening',()=>{
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.match(html,/<div id="cdp-kings-phase-nav-top" hidden><\/div>\s*<div id="cdp-kings-list"><\/div>\s*<div id="cdp-kings-phase-nav-bottom" hidden><\/div>/);
 assert.ok(html.indexOf('/public/royal-lineage-navigation.js')<html.indexOf('/public/assets/generated/map-scripts.2b9385b0203b.js'));
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const modal=source.slice(source.indexOf('        function showCountryInfoModal('));
 assert.ok(modal.indexOf('_renderKingsPhaseNavigation(cInfo);')<modal.indexOf('_renderKings(cInfo, initialKingsView);'));
});
