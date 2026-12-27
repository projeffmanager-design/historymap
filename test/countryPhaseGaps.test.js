const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
const royal=require('../public/goryeo-royal-lineage');
const country={_id:'merged',name:'고려(高麗)',name_zh:'高麗',start:901,end:1392,flag:'goryeo-flag',description:'918년 왕건이 세운 고려',military:'고려 군사',capital:'고려 수도',ethnicity:'고려 민족',history:[
 {_id:'wang',name:'고려(高麗)',start_year:918,start_month:7,end_year:1392,end_month:6,description:'',flag:''},
 {_id:'joseon',name:'조선(朝鮮)',start_year:1392,start_month:7,end_year:1897,end_month:9,description:'',flag:'joseon-flag'},
 {_id:'empire',name:'대한제국(大韓帝國)',start_year:1897,start_month:10,end_year:1910,end_month:8,description:'',flag:''},
 {_id:'republic',name:'대한민국(大韓民國)',start_year:1919,start_month:4,end_year:null,description:'',flag:'republic-flag'}]};
function fixture(){
 const context=vm.createContext({document:{getElementById:id=>({value:id==='yearInput'?'1919':'3'})},window:{},yearMonthToTotalMonths:(y,m)=>y*12+m-1});
 const a=source.indexOf('function getEffectiveCountryInfo('),b=source.indexOf('\nfunction getCountryInfoById(',a);vm.runInContext(source.slice(a,b),context);
 const c=source.indexOf('    function isCountryActiveAt('),d=source.indexOf('    // 셋팅 함수:',c);vm.runInContext(source.slice(c,d),context);
 return context;
}
test('March 1919 does not resurrect base Goryeo; April uses the recorded Republic phase without modifying the data',()=>{
 const f=fixture(),before=JSON.stringify(country);
 const march=f.getEffectiveCountryInfo(country,1919,3),april=f.getEffectiveCountryInfo(country,1919,4);
 assert.equal(march._countryPhaseMissing,true);assert.equal(march.name,'국호 기록 없음');assert.equal(march.flag,'');assert.equal(march.territory_enabled,false);
 assert.equal(f.getMapCountryDisplayName(country,1919,3),'');assert.equal(f.isCountryActiveAt(march,1919,3),false);assert.equal(royal.getDynasty(march),null);
 assert.equal(april.name,'대한민국(大韓民國)');assert.equal(april.start,1919);assert.equal(april.start_month,4);assert.equal(april.end,null);assert.equal(april.flag,'republic-flag');
 assert.equal(f.isCountryActiveAt(april,1919,4),true);assert.equal(JSON.stringify(country),before);
});
test('dynasty changes and missing intervals honor the exact inclusive month boundaries',()=>{
 const f=fixture(),name=(y,m)=>f.getEffectiveCountryInfo(country,y,m).name;
 assert.equal(name(1392,6),'고려(高麗)');assert.equal(name(1392,7),'조선(朝鮮)');
 assert.equal(name(1897,9),'조선(朝鮮)');assert.equal(name(1897,10),'대한제국(大韓帝國)');
 assert.equal(name(1910,8),'대한제국(大韓帝國)');assert.equal(name(1910,9),'국호 기록 없음');
 assert.equal(name(1919,3),'국호 기록 없음');assert.equal(name(1919,4),'대한민국(大韓民國)');
});
test('another era cannot inherit Goryeo descriptions, flags, capitals or military data',()=>{
 const f=fixture();
 for(const [year,month] of [[1392,7],[1897,10],[1919,4]]){
  const c=f.getEffectiveCountryInfo(country,year,month);
  assert.equal(c.description,'');assert.equal(c.military,'');assert.equal(c.capital,'');assert.equal(c.ethnicity,'');assert.equal(c.name_zh,'');
  assert.notEqual(c.flag,'goryeo-flag');
 }
 const original=f.getEffectiveCountryInfo(country,981,1);assert.equal(original.flag,'goryeo-flag');assert.equal(original.description,country.description);
 const silla={name:'신라',start:-57,end:935,flag:'shared-silla-flag',history:[{name:'사로국',start_year:-57,end_year:502}]};
 assert.equal(f.getEffectiveCountryInfo(silla,157,1).flag,'shared-silla-flag','a phase within the base lifetime may still use shared defaults');
});
test('effective snapshots can be resolved again in another month without losing the original base metadata',()=>{
 const f=fixture();
 const republic=f.getEffectiveCountryInfo(country,1919,4),back=f.getEffectiveCountryInfo(republic,981,1);
 assert.equal(back.name,'고려(高麗)');assert.equal(back.description,country.description);assert.equal(back.flag,'goryeo-flag');
 assert.equal(Object.keys(republic).includes('_countryBase'),false);
 f.getEffectiveCountryInfo._frameMemo={point:1919*12+2,values:new WeakMap()};
 const gap=f.getEffectiveCountryInfo(country,1919,3);assert.equal(f.getEffectiveCountryInfo(gap,1919,3),gap);
 assert.equal(f.getEffectiveCountryInfo(gap,1919,4).name,'대한민국(大韓民國)');
});
test('legacy countries without dated phases keep their existing identity, while gap panels never show all old kings',()=>{
 const f=fixture(),legacy={name:'기존 국가',start:100,end:200,history:[]};assert.equal(f.getEffectiveCountryInfo(legacy,150,1),legacy);
 const container={innerHTML:''};f.document.getElementById=()=>container;f.window.GoryeoRoyalLineage={destroy(){throw Error('not used by this context');}};
 const context=vm.createContext({document:{getElementById:()=>container},window:{GoryeoRoyalLineage:{destroy(){}}},kings:{merged:[{name:'왕건',start:918,end:943}]}});
 const a=source.indexOf('        function _renderKings('),b=source.indexOf('        function _renderMilitary(',a);vm.runInContext(source.slice(a,b),context);
 context._renderKings(f.getEffectiveCountryInfo(country,1919,3));assert.match(container.innerHTML,/국호와 왕 정보가 없습니다/);assert.ok(!container.innerHTML.includes('왕건'));
});
test('the open country panel follows phase changes, keeps the active tab, avoids repeat renders and preserves editing drafts',()=>{
 const f=fixture(),opened=[],state={active:true,editor:false};
 f._currentCInfo=f.getEffectiveCountryInfo(country,981,1);
 f.panel={classList:{contains:()=>state.active},querySelector:()=>({dataset:{tab:'kings'}}),querySelectorAll:()=>state.editor?[{style:{display:'block'}}]:[]};
 f.document.querySelector=()=>null;
 f.getCountryInfoById=(_id,year,month)=>f.getEffectiveCountryInfo(country,year,month);
 f.showCountryInfoModal=(info,tab)=>{opened.push({info,tab});f._currentCInfo=info;};
 const a=source.indexOf('        window._refreshCountryDetailsForTime ='),b=source.indexOf('        // ── 공개 함수: 패널 열기',a);vm.runInContext(source.slice(a,b),f);
 f.window._refreshCountryDetailsForTime(1919,3);assert.equal(opened[0].info._countryPhaseMissing,true);assert.equal(opened[0].tab,'kings');
 f.window._refreshCountryDetailsForTime(1919,4);assert.equal(opened[1].info.name,'대한민국(大韓民國)');
 f.window._refreshCountryDetailsForTime(1920,1);assert.equal(opened.length,2);
 state.editor=true;f.window._refreshCountryDetailsForTime(981,1);assert.equal(opened.length,2);
 state.editor=false;f.window._refreshCountryDetailsForTime(981,1);assert.equal(opened[2].info.name,'고려(高麗)');
 state.active=false;f.window._refreshCountryDetailsForTime(1919,4);assert.equal(opened.length,3);
});


test('a missing-phase placeholder can never be submitted as an edit to the underlying country',async()=>{
 const alerts=[];
 const context=vm.createContext({_currentCInfo:{_countryPhaseMissing:true},alert:message=>alerts.push(message),fetch:()=>{throw Error('must not send');},localStorage:{getItem(){throw Error('must not read token');}}});
 let a=source.indexOf('        async function _saveOvField('),b=source.indexOf('        // ── 군사 편집',a);vm.runInContext(source.slice(a,b),context);
 a=source.indexOf('        async function _saveField(');b=source.indexOf('        // ── 탭별 편집 버튼',a);vm.runInContext(source.slice(a,b),context);
 await context._saveOvField({description:'placeholder'});await context._saveField('military','placeholder');
 assert.equal(alerts.length,2);assert.ok(alerts.every(message=>message.includes('국호 이력을 먼저 등록')));
});
