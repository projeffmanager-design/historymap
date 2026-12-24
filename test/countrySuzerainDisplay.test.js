'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
function element(){return {dataset:{},children:[],hidden:false,handlers:{},setAttribute(){},append(...items){this.children.push(...items);},replaceChildren(){this.children=[];},addEventListener(type,fn){this.handlers[type]=fn;}};}
function fixture(){
 const countries={master:{_id:'master',name:'고려',name_zh:'高麗',start:918,end:1392},second:{_id:'second',name:'다른 종주국',start:900,end:1400},expired:{_id:'expired',name:'멸망한 국가',start:900,end:959}};
 const child={_id:'child',name:'북송',name_zh:'北宋',start:960,end:1127,predecessor_relations:[{relation_type:'vassal',predecessor_country_id:'master',year:960,month:10,end_year:1127,end_month:3}]};countries.child=child;
 const container=element(),opened=[],time={year:981,month:1},lookups=[];
 const context=vm.createContext({territoryRelationView:'independent',window:{},document:{getElementById:id=>id==='cdp-suzerains'?container:null,createElement:element},
  getCurrentYearMonth:()=>({...time}),yearMonthToTotalMonths:(y,m)=>y*12+m-1,getEffectiveCountryInfo:c=>c,
  getCountryInfoById:(id,y,m)=>{lookups.push([id,y,m]);return countries[id]||null;},showCountryInfoModal:c=>opened.push(c)});
 const a=source.indexOf('    function isCountryActiveAt('),b=source.indexOf('    // 셋팅 함수:',a);assert(a>=0&&b>a);vm.runInContext(source.slice(a,b),context);
 const c=source.indexOf('        function _renderSuzerains('),d=source.indexOf('        window._refreshCountrySuzerainsForTime',c);assert(c>=0&&d>c);vm.runInContext(source.slice(c,d),context);
 return {context,countries,child,container,opened,time,lookups};
}
test('map country labels omit suzerain prefixes in both territory views and keep historical names',()=>{
 const f=fixture();for(const view of ['independent','suzerain']){f.context.territoryRelationView=view;assert.equal(f.context.getMapCountryDisplayName(f.child,981,1),'북송(北宋)');}
 assert.equal(f.context.getMapCountryDisplayName(null,981,1),'');
 f.context.getEffectiveCountryInfo=()=>({name:'남송',name_zh:'南宋'});assert.equal(f.context.getMapCountryDisplayName(f.child,1200,1),'남송(南宋)');
});
test('suzerain relations honor inclusive months, missing bounds, country lifetimes and duplicate IDs',()=>{
 const f=fixture(),active=(y,m)=>Array.from(f.context.getActiveCountrySuzerains(f.child,y,m),x=>x._id);
 assert.deepEqual(active(960,9),[]);assert.deepEqual(active(960,10),['master']);assert.deepEqual(active(1127,3),['master']);assert.deepEqual(active(1127,4),[]);
 f.child.predecessor_relations.push({relation_type:'vassal',predecessor_country_id:'master'},{relation_type:'vassal',predecessor_country_id:'second'},{relation_type:'vassal',predecessor_country_id:'expired'},{relation_type:'alliance',predecessor_country_id:'second'},{relation_type:'vassal',predecessor_country_id:'missing'},{relation_type:'vassal',predecessor_country_id:'child'});
 assert.deepEqual(active(981,1),['master','second']);assert.deepEqual(active(1500,1),[]);
 assert(f.lookups.some(([id,y,m])=>id==='master'&&y===981&&m===1));
});
test('country details link to the current suzerain and clear stale links outside the relationship period',()=>{
 const f=fixture();f.context._renderSuzerains(f.child);assert.equal(f.container.hidden,false);assert.equal(f.container.children[0].textContent,'종주국 :');const link=f.container.children[1];assert.equal(link.textContent,'고려(高麗)');
 f.time.year=1000;link.handlers.click();assert.equal(f.opened[0]._id,'master');assert(f.lookups.some(([id,y])=>id==='master'&&y===1000));
 f.time.year=1127;f.time.month=4;f.context._renderSuzerains(f.child);assert.equal(f.container.hidden,true);assert.equal(f.container.children.length,0);
 f.time.year=981;f.time.month=1;f.context._renderSuzerains(f.child);assert.equal(f.container.hidden,false);f.context._renderSuzerains(f.countries.master);assert.equal(f.container.hidden,true);assert.equal(f.container.children.length,0);
});

test('country lineage nodes also show only the country name for base and historical phases',()=>{
 const f=fixture();f.context._esc=value=>String(value||'');f.context._lineagePeriodVisualHeight=()=>44;
 const a=source.indexOf('        function _lineageCountryPhaseHtml('),b=source.indexOf('        function _renderLineageBranch(',a);vm.runInContext(source.slice(a,b),f.context);
 for(const country of [f.child,{...f.child,history:[{name:'북송',name_zh:'北宋',start_year:960,end_year:1127}]}]){
  const html=f.context._lineageCountryPhaseHtml(country,{namePrefix:'고려(高麗)'});assert(html.includes('북송'));assert(!html.includes('고려'));assert(!html.includes('cdp-lineage-vassal-prefix'));
 }
});
