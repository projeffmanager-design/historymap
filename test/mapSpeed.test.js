'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {GeometryIndex,SpeedMetrics}=require('../public/map-runtime');
const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
function section(a,b){const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start);return source.slice(start,end);}
function legacy(ring,lat,lng){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[0]>lng)!==(b[0]>lng)&&lat<(b[1]-a[1])*(lng-a[0])/(b[0]-a[0])+a[1])inside=!inside;}return inside;}
function circle(count,x=127,y=38){const ring=Array.from({length:count},(_,i)=>{const angle=i/count*Math.PI*2;return [x+Math.cos(angle),y+Math.sin(angle)];});ring.push(ring[0].slice());return ring;}
test('indexed ray checks match the previous algorithm for dense, concave, boundary and island points',()=>{
 const index=new GeometryIndex();let seed=71;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
 const rings=[circle(4096),[[0,0],[3,0],[3,3],[2,1],[1,3],[0,3],[0,0]],[[0,0],[1,0],[1,1],[0,1],[0,0]]];
 for(const ring of rings){const geometry={type:'Polygon',coordinates:[ring]},p=index.prepare(geometry).polygons[0],b=p.bounds;
  const points=ring.filter((_,i)=>i%Math.max(1,Math.floor(ring.length/25))===0).concat(Array.from({length:1500},()=>[b.minLng-.1+random()*(b.maxLng-b.minLng+.2),b.minLat-.1+random()*(b.maxLat-b.minLat+.2)]));
  for(const [lng,lat] of points)assert.equal(index.contains(p,lat,lng),legacy(ring,lat,lng));
 }
});
test('geometry metadata reuses original coordinates and remains fresh after explicit edit invalidation',()=>{
 const geometry={type:'MultiPolygon',coordinates:[[[[0,0],[2,0],[2,2],[0,2],[0,0]],[[.5,.5],[1,.5],[1,1],[.5,.5]]],[[[10,10],[11,10],[11,11],[10,10]]]]},before=structuredClone(geometry),index=new GeometryIndex();
 const prepared=index.prepare(geometry);assert.equal(prepared.polygons.length,2);assert.equal(prepared.polygons[0].ring,geometry.coordinates[0][0]);assert.equal(index.prepare({...geometry}),prepared);assert.equal(index.builds,1);assert.deepEqual(geometry,before);
 geometry.coordinates[0][0][1]=[3,0];index.clear();assert.notEqual(index.prepare(geometry),prepared);assert.equal(index.prepare(geometry).polygons[0].bounds.maxLng,3);
});
test('dense polygon point queries inspect a small candidate set without simplifying its vertices',()=>{
 const ring=circle(20000),index=new GeometryIndex(),p=index.prepare({type:'Polygon',coordinates:[ring]}).polygons[0];assert.equal(p.ring.length,20001);
 const before=index.edgeChecks;for(let i=0;i<100;i++)index.contains(p,38,126.5+i/100);
 assert.ok(index.edgeChecks-before<20000*100/10);
 const retained=p.bins.reduce((sum,bin)=>sum+bin.length,0);assert.ok(retained<ring.length*8);
});
test('pathological long zigzag edges cannot create an excessive index',()=>{
 const ring=Array.from({length:1024},(_,i)=>[i%2?10:0,i/100]);ring.push(ring[0]);const index=new GeometryIndex(),p=index.prepare({type:'Polygon',coordinates:[ring]}).polygons[0];assert.equal(p.bins,null);assert.equal(index.contains(p,2,3),legacy(ring,2,3));
});
test('frame history memo preserves reverse priority, month boundaries and immediately sees edits next frame',()=>{
 const context=vm.createContext({yearMonthToTotalMonths:(year,month)=>year*12+month,normalizeHistoryNumber:(v,f)=>v==null||v===''?f:Number.parseInt(v,10)});
 vm.runInContext(section('    function getActiveHistoryInfo(', '    /** 연도와 월'),context);
 const fn=context.getActiveHistoryInfo,history=[{start_year:100,end_year:200,name:'old'},{start_year:150,start_month:5,end_year:160,end_month:4,name:'new'}];
 fn._frameMemo={month:150*12+5,values:new WeakMap()};const first=fn(history,150*12+5);assert.equal(first.record,history[1]);assert.equal(fn(history,150*12+5),first);assert.equal(fn(history,150*12+4).record,history[0]);
 fn._frameMemo=undefined;history[1].end_year=149;assert.equal(fn(history,150*12+5).record,history[0]);
 fn._frameMemo={month:999*12+1,values:new WeakMap()};assert.equal(fn(history,999*12+1),null);assert.equal(fn._frameMemo.values.has(history),true);
});
test('speed samples stay bounded and finish records once, including disabled production mode',()=>{
 let now=0;const metrics=new SpeedMetrics({now:()=>now,maxSamples:3}),span=metrics.start('map');now=5;span.phase('geometry');now=9;span.finish();span.finish();assert.deepEqual(metrics.samples.map(x=>[x.name,x.ms]),[['map:geometry',5],['map',9]]);
 for(let i=0;i<100;i++)metrics.record('one',i);assert.equal(metrics.samples.length,3);assert.equal(new SpeedMetrics({enabled:false}).start('off'),null);
});
test('globe update skips hidden Leaflet overlays and no longer copies unused hierarchy rings',()=>{
 const body=section("        _mapTiming?.phase('territories');", "        _mapTiming?.phase('overlays');");assert.match(body,/if \(!window\._is3dMode && window\._prefer2dEditing === true\)/);assert.ok(body.indexOf('if (!window._is3dMode && window._prefer2dEditing === true)')<body.indexOf('riverLayerGroup.clearLayers()'));
 assert.ok(!source.includes('_3d_pushRings'));assert.match(source,/_territoryGeometryIndex\?\.clear\(\)/);assert.match(source,/finally \{getActiveHistoryInfo\._frameMemo=_previousHistoryMemo/);
});
test('stable geometry identities and worker size estimates are reused and cleared after editing',()=>{
 const index=new GeometryIndex(),geometry={type:'Polygon',coordinates:[circle(2000)]};let weights=0;
 const first=index.identity(geometry),weigh=()=>++weights*100;
 for(let i=0;i<100;i++){assert.equal(index.identity({...geometry}),first);assert.equal(index.weight({...geometry},weigh),100);}
 assert.equal(weights,1);index.clear();assert.notEqual(index.identity(geometry),first);assert.equal(index.weight(geometry,weigh),200);
});

test('outline cache keys track ownership, styles and explicit same-reference geometry edits',()=>{
 const context=vm.createContext({window:{},MapRuntime:require('../public/map-runtime')});
 vm.runInContext(section('    function getHistoryCountryOutlineKey(', '    function ensureHistoryCountryOutlineWorker('),context);
 const f={id:'a',properties:{country_id:'c',level:'city',fillColor:'#123',color_key:'c1'},geometry:{type:'Polygon',coordinates:[circle(300)]}};
 const key=()=>context.getHistoryCountryOutlineKey([f],'all');let previous=key();assert.equal(key(),previous);
 for(const [property,value] of [['country_id','d'],['fillColor','#456'],['color_key','c2']]){f.properties[property]=value;const next=key();assert.notEqual(next,previous);previous=next;}
 context.window._territoryGeometryIndex.clear();assert.notEqual(key(),previous);
});
test('same-count territory replacement advances the globe cache version',()=>{
 const context=vm.createContext({window:{_3dTerritoryData:{city:[{}]}},_lastTerritoryDataRef:null,_territoryDataVersion:0});
 const code=section('                const _td = window._3dTerritoryData;', '                const _lodMode = getLodMode(mlMap);');
 const version=()=>vm.runInContext('{'+code+';_territoryDataVersion;}',context);
 assert.equal(version(),1);assert.equal(version(),1);context.window._3dTerritoryData={city:[{}]};assert.equal(version(),2);
});

test('pending background tiles never stall year refresh after historical sources exist',()=>{
 const {canRefreshStyle}=require('../public/map-runtime');
 assert.equal(canRefreshStyle({isStyleLoaded:()=>false,getSource:()=>undefined}),false);
 assert.equal(canRefreshStyle({isStyleLoaded:()=>true}),true);
 assert.equal(canRefreshStyle({isStyleLoaded:()=>false,getSource:id=>id==='territories-country'?{}:undefined}),true);
 const body=section('            function _refreshLayersThrottled()', '                const { year, month }');
 let loaded=false, refreshes=0, listener;
 const context=vm.createContext({
     MapRuntime:{canRefreshStyle}, _waitingForStyleLoad:false, window:{_is3dMode:true},
     mlMap:{
         isStyleLoaded:()=>loaded,
         on(event, callback){assert.equal(event,'render');assert.equal(listener,undefined);listener=callback;},
         off(event, callback){assert.equal(event,'render');assert.equal(listener,callback);listener=undefined;},
     },
     refreshLayers(){refreshes++;},
 });
 vm.runInContext(body+'}',context);
 context._refreshLayersThrottled();
 context._refreshLayersThrottled();
 listener();
 assert.equal(refreshes,0);
 loaded=true;
 listener();
 assert.equal(refreshes,1);
 assert.equal(listener,undefined);
});

test('territory uploads skip identical snapshots while keeping style, source replacement and edits fresh',()=>{
 const {SourceDataCache}=require('../public/map-runtime'),index=new GeometryIndex(),writes=[],writer=new SourceDataCache(g=>index.identity(g));
 const geometry={type:'MultiPolygon',coordinates:[[[[0,0],[2,0],[2,2],[0,0]],[[.1,.1],[.2,.1],[.2,.2],[.1,.1]]],[[[4,4],[5,4],[5,5],[4,4]]]]};
 const f={type:'Feature',id:'t',properties:{fillColor:'#123',country_id:'a'},geometry},data={type:'FeatureCollection',features:[f]},source={setData:value=>writes.push(value)};
 const before=structuredClone(data);writer.remember(source,data);
 for(let i=0;i<100;i++)assert.equal(writer.write(source,{...data,features:[{...f,properties:{...f.properties},geometry:{...geometry}}]}),false);
 assert.equal(writes.length,0);assert.deepEqual(data,before);assert.equal(writer.skipped,100);
 f.properties.fillColor='#456';assert.equal(writer.write(source,data),true);
 f.properties.country_id='b';assert.equal(writer.write(source,data),true);
 geometry.coordinates[0][0][1]=[3,0];index.clear();assert.equal(writer.write(source,data),true);
 assert.equal(writer.write({setData:value=>writes.push(value)},data),true);
 assert.equal(writes.length,4);assert.equal(writes[0],data);
 const failing={setData(){throw Error('retry');}};assert.throws(()=>writer.write(failing,data),/retry/);assert.throws(()=>writer.write(failing,data),/retry/);
});
test('country phase memo preserves month priority and reads edits again after each frame',()=>{
 const context=vm.createContext({document:{getElementById:id=>({value:id==='yearInput'?'983':'1'})}});
 vm.runInContext(section('function getEffectiveCountryInfo(', '\nfunction getCountryInfoById('),context);
 const fn=context.getEffectiveCountryInfo,country={_id:'c',name:'base',color:'#123',history:[{name:'A',start_year:900,end_year:1000},{name:'B',color:'#456',start_year:983,start_month:2}]};
 fn._frameMemo={point:983*12,values:new WeakMap()};const first=fn(country);assert.equal(first.name,'A');assert.equal(fn(country,983,1),first);assert.equal(fn(country,983,2).name,'B');
 fn._frameMemo=undefined;country.history[0].color='#789';assert.equal(fn(country,983,1).color,'#789');
 assert.match(source,/finally \{getActiveHistoryInfo\._frameMemo=_previousHistoryMemo;getEffectiveCountryInfo\._frameMemo=_previousCountryMemo/);
});
test('stationary render frames do not repeat marker projection; camera, viewport and new chunks do',()=>{
 const {CameraGate}=require('../public/map-runtime');let now=0,projected=0,unprojected=0,lng=0,zoom=4,pitch=0;
 const marker=()=>({getLngLat:()=>({lng:0,lat:0}),getElement:()=>el}),el={style:{},dataset:{ml3dPriority:'1'},classList:{contains:()=>false}};
 const context=vm.createContext({_cullCameraGate:new CameraGate(),_last3dCullAt:0,performance:{now:()=>now},_mobile3dPerformance:false,window:{},_3dMarkers:[marker()],_haverDist:()=>1,
 _cullCanvas:{style:{width:'1000px',height:'800px'}},
 _m:{getCenter:()=>({lng,lat:0}),getZoom:()=>zoom,getPitch:()=>pitch,getBearing:()=>0,unproject:()=>{unprojected++;return{lng:0,lat:0};},project:()=>{projected++;return{x:500,y:400};}}});
 vm.runInContext(section('                _3dRenderListener = () => {', "                _m.on('render', _3dRenderListener);"),context);
 const render=()=>{now+=100;context._3dRenderListener();};for(let i=0;i<100;i++)render();assert.equal(projected,1);
 lng=1;render();assert.equal(projected,2);zoom=5;render();assert.equal(projected,3);
 context._cullCanvas.style.width='900px';render();assert.equal(projected,4);context._3dMarkers.push(marker());render();assert.equal(projected,6);
 context._m.getTerrain=()=>({source:'dem'});render();assert.equal(projected,8);render();assert.equal(projected,10);
 assert.equal(el.style.visibility,'');
 assert.equal(unprojected,0);
 pitch=25;render();assert.equal(unprojected,3);
});

test('country fallback checks dates only for matching names and still picks the first active match',()=>{
 let checked=0;const countries=Array.from({length:200},(_,i)=>({_id:String(i),name:'unrelated'+i}));
 countries.splice(100,0,{_id:'old',name:'China',active:false},{_id:'first',name_eng:'China',active:true},{_id:'second',name_chi:'China',active:true});
 const context=vm.createContext({window:{_activeCastlesForTerritory:[]},MapRuntime:require('../public/map-runtime'),countries,castles:[],yearMonthToTotalMonths:(y,m)=>y*12+m,isCountryActiveAt:c=>{checked++;return !!c.active;}});
 vm.runInContext(section('    function calculateDominantCountry(', '    // 🚩 [수정] territory의 Bounding Box'),context);
 const territory={country:'China',type:'Polygon',coordinates:[[[0,0],[2,0],[2,2],[0,0]]]};
 assert.equal(context.calculateDominantCountry(territory,982,1).countryId,'first');assert.equal(checked,2);
 checked=0;territory.country='missing';assert.equal(context.calculateDominantCountry(territory,982,1),null);assert.equal(checked,0);
});
test('pending background tiles do not stall province-only or city-only territory sources',()=>{
 const {canRefreshStyle}=require('../public/map-runtime');
 for(const level of ['province','city'])assert.equal(canRefreshStyle({isStyleLoaded:()=>false,getSource:id=>id==='territories-'+level?{}:undefined}),true);
});

test('country labels retain loaded DOM and SVGs across pans but update names, colors, ethnicity and positions',()=>{
 let svgs=0,elements=0,htmlWrites=0,moves=0;
 const context=vm.createContext({countryId:'c',_lYear:982,_lMonth:1,layerVisibility:{ethnicLabel:true},_3dMarkersMap:new Map(),_3dMarkers:[],_m:{},createCountryFlagSvg:color=>{svgs++;return '<svg fill="'+color+'"></svg>' ;},
 getMapCountryDisplayName:c=>c.name,document:{createElement(){elements++;return {style:{},dataset:{},set innerHTML(v){htmlWrites++;this.html=v;}};}},
 maplibregl:{Marker:class{constructor({element}){this.el=element;}setLngLat([lng,lat]){this.position={lng,lat};moves++;return this;}getLngLat(){return this.position;}getElement(){return this.el;}addTo(){return this;}}}});
 const body=section('                        const countryColor = country.color', '                    });\n                }\n\n                // 화면과 지표면을 벗어난 HTML 마커를 숨긴다.');
 vm.runInContext('function renderLabel(country,labelLat,labelLng){'+body+'}',context);
 const country={_id:'c',name:'old',color:'#123',start:900,end:1000,ethnicity:'x'};
 context.renderLabel(country,38,127);for(let i=0;i<100;i++)context.renderLabel(country,38,127);
 assert.equal(svgs,1);assert.equal(elements,1);assert.equal(htmlWrites,1);assert.equal(moves,1);
 context.renderLabel(country,39,128);assert.equal(moves,2);assert.equal(svgs,1);
 for(const [property,value] of [['name','new'],['color','#456'],['ethnicity','y']]){country[property]=value;context.renderLabel(country,39,128);}
 assert.equal(svgs,4);assert.equal(elements,1);assert.equal(htmlWrites,4);assert.equal(moves,2);
});

test('dragging the timeline previews the latest map date and commits details once on release', () => {
    const frames = new Map();
    const timers = new Map();
    const inputHandlers = {};
    const calls = [];
    let nextId = 0;
    let now = 0;
    const yearInput = { value: 400 };
    const monthInput = { value: 1 };
    const slider = {
        value: 400,
        focus() {},
        setPointerCapture() {},
        addEventListener(type, action) { inputHandlers[type] = action; },
        dispatchEvent(event) { inputHandlers[event.type]?.(event); }
    };
    const context = vm.createContext({
        combinedSlider: slider, yearInput, monthInput, timelineDetailTime: null,
        _mobileTimeCommitTimer: null, mobileFirstPaint: false, playInterval: null, Event,
        window: { _refreshCountryLineageForTime: () => calls.push('lineage') },
        document: { getElementById: () => ({ getBoundingClientRect: () => ({ left: 0, width: 1000 }) }),
            body: { classList: { add() {}, remove() {} } } },
        timelineRailScale: () => ({ toMonths: value => Math.round(value * 1000) }),
        totalMonthsToYearMonth: year => ({ year, month: 1 }),
        getCurrentYearMonth: () => ({ year: Number(yearInput.value), month: Number(monthInput.value) }),
        performance: { now: () => now },
        setTimeout(action) { timers.set(++nextId, action); return nextId; },
        clearTimeout: id => timers.delete(id),
        requestAnimationFrame(action) { frames.set(++nextId, action); return nextId; },
        cancelAnimationFrame: id => frames.delete(id),
        updateMap: year => calls.push('map:' + year),
        updateUI: (year, month, preview) => calls.push((preview ? 'preview:' : 'details:') + year),
        updateTime: year => calls.push('commit:' + year)
    });
    const raf = () => {
        const queued = [...frames.values()];
        frames.clear();
        queued.forEach(action => action());
    };
    const pointer = (type, clientX) => inputHandlers[type]({ type, clientX, pointerId: 1, button: 0, preventDefault() {} });
    vm.runInContext(section('        const timelineRail = document.getElementById(\'timeline-rail\');',
        '        // 초기 슬라이더 툴팁'), context);
    pointer('pointerdown', 500);
    raf();
    assert.equal(timers.size, 1);
    const initialUpdate = [...timers.values()][0];
    timers.clear();
    initialUpdate();
    now = 32;
    pointer('pointermove', 550);
    raf();
    pointer('pointermove', 650);
    raf();
    assert.equal(timers.size, 1);
    assert.deepEqual(calls, ['preview:500', 'map:500', 'preview:550', 'preview:650']);
    assert.equal(context.timelineDetailTime.year, 400);
    pointer('pointerup', 700);
    assert.equal(timers.size, 0);
    raf();
    raf();
    assert.equal(context.timelineDetailTime, null);
    assert.deepEqual(calls.slice(-3), ['preview:700', 'commit:700', 'lineage']);
});

test('timeline territory geometry reduces preview vertices, preserves rings and returns exact geometry on commit', () => {
    const context = vm.createContext({});
    vm.runInContext(section('function simplifyCoordinates(', 'let _dominantCountryCache = new Map()'), context);
    const ring = circle(2048);
    const original = structuredClone(ring);
    const territory = { _id: 'same-place', type: 'Polygon', coordinates: [ring] };
    const previewTolerance = context.getTimelineTerritoryTolerance(5);
    const first = context.getSimplifiedGeometry(territory, previewTolerance);
    assert.ok(first.coordinates[0].length < ring.length / 10);
    assert.deepEqual(first.coordinates[0][0], first.coordinates[0].at(-1));
    assert.equal(context.getSimplifiedGeometry(territory, previewTolerance), first);
    assert.equal(context.getSimplifiedGeometry(territory, 0).coordinates, territory.coordinates);
    assert.deepEqual(ring, original);
    const edited = { ...territory, coordinates: [circle(2048, 128, 39)] };
    assert.notEqual(context.getSimplifiedGeometry(edited, previewTolerance), first);
});


test('mobile defaults to low-spec without overriding stored modes or early 2D links', () => {
    const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
    const bootstrap = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map(match => match[1]).find(script => script.includes("const key = 'koreamanri:map-performance'"));
    assert.ok(bootstrap);
    const start = (mode, href, { width = 1440, userAgent = '', platform = '', maxTouchPoints = 0 } = {}) => {
        const links = [];
        const window = { innerWidth: width };
        const dataset = {};
        const storage = new Map([['koreamanri:map-performance', mode]]);
        let replacement;
        vm.runInNewContext(bootstrap, {
            window, URL, navigator:{ userAgent, platform, maxTouchPoints }, location:{ href },
            history:{ replaceState(_state, _title, url) { replacement = url; } },
            localStorage:{ getItem:key => storage.get(key), setItem:(key, value) => storage.set(key, value) },
            document:{ documentElement:{ dataset }, createElement:() => ({}), head:{ appendChild:link => links.push(link) } }
        });
        return { window, dataset, storage, links, replacement };
    };

    const standard = start(undefined, 'https://example.test/');
    assert.equal(standard.dataset.mapPerformance, 'standard');
    assert.deepEqual(standard.links.map(link => link.as), ['style', 'script']);
    for (const device of [
        { width: 390 },
        { width: 1100, userAgent: 'Android' },
        { width: 1180, platform: 'MacIntel', maxTouchPoints: 5 },
    ]) {
        const mobile = start(undefined, 'https://example.test/', device);
        assert.equal(mobile.dataset.mapPerformance, 'lite');
        assert.equal(mobile.window._prefer2dEditing, true);
        assert.equal(mobile.storage.get('koreamanri:map-performance'), undefined);
        assert.deepEqual(mobile.links, []);
        const override = start('standard', 'https://example.test/', device);
        assert.equal(override.dataset.mapPerformance, 'standard');
        assert.equal(override.links.length, 2);
    }
    const lite = start('lite', 'https://example.test/');
    assert.equal(lite.dataset.mapPerformance, 'lite');
    assert.equal(lite.window._prefer2dEditing, true);
    assert.deepEqual(lite.links, []);
    const direct = start('standard', 'https://example.test/?mapMode=lite&articleId=example');
    assert.equal(direct.storage.get('koreamanri:map-performance'), 'lite');
    assert.equal(direct.replacement.search, '?articleId=example');
    assert.deepEqual(direct.links, []);
});


test('low-spec viewport updates coalesce while moving and reuse already covered bounds', () => {
    const queue = new Map();
    let nextId = 0;
    let paints = 0;
    let labels = 0;
    const bounds = { covered:true };
    const context = vm.createContext({
        isLiteMap:() => true, liteViewportMoving:true,
        liteViewportNeedsPaint:false, liteRenderedZoom:7, liteViewportPaintTimer:null,
        window:{ _lastMarkerRenderBounds:{ contains:view => view.covered } },
        map:{ getZoom:() => 7, getBounds:() => bounds },
        applyLODMode:skipRender => assert.equal(skipRender,true),
        getCurrentYearMonth:() => ({ year:1000, month:5 }),
        updateMap:(year, month) => { assert.equal(year,1000); assert.equal(month,5); paints++; },
        _applyMarkerLabelDeclutter:() => { labels++; },
        requestAnimationFrame:callback => callback(),
        setTimeout(callback) { queue.set(++nextId, callback); return nextId; },
        clearTimeout:id => queue.delete(id)
    });
    vm.runInContext(section('function scheduleLiteViewportPaint(', 'function updateMap('), context);
    const flush = () => { const jobs = [...queue.values()]; queue.clear(); jobs.forEach(job => job()); };
    context.scheduleLiteViewportPaint(true);
    context.scheduleLiteViewportPaint(true);
    assert.equal(queue.size,0);
    context.liteViewportMoving = false;
    context.scheduleLiteViewportPaint();
    context.scheduleLiteViewportPaint();
    assert.equal(queue.size,1);
    flush();
    assert.equal(paints,1);

    context.scheduleLiteViewportPaint();
    flush();
    assert.equal(paints,1);
    assert.equal(labels,1);

    bounds.covered = false;
    context.scheduleLiteViewportPaint();
    flush();
    assert.equal(paints,2);
});


test('only the low-spec territory canvas overrides retina during its update', () => {
    const calls = [];
    const L = { Browser:{ retina:true } };
    L.canvas = options => ({
        options,
        _update() { calls.push(L.Browser.retina); }
    });
    const context = vm.createContext({ L });
    vm.runInContext(section('function createTerritoryCanvas(', 'function territoryIntersectsView('), context);
    const lite = context.createTerritoryCanvas(true);
    const standard = context.createTerritoryCanvas(false);
    lite._update();
    standard._update();
    assert.deepEqual(calls,[false,true]);
    assert.equal(L.Browser.retina,true);
    assert.equal(lite.options.padding,0.25);
});


test('low-spec territory rendering keeps separate lower-level areas and applies opacity once', () => {
    const context = vm.createContext({});
    vm.runInContext(section('    function collectLiteTerritoryLayers(', '    function addHistoryCountryOutlineAsync('), context);
    const make = (id, level, lng) => ({
        id, properties:{ level },
        geometry:{ type:'Polygon', coordinates:[[[lng,30],[lng+1,30],[lng+1,31],[lng,30]]] }
    });
    const broad = make('broad','country',120);
    const distantProvince = make('distant-province','province',127);
    const borderCity = make('border-city','city',130);
    const neutral = make('neutral','city',131);
    const result = context.collectLiteTerritoryLayers(new Map([
        ['goryeo',{ features:[borderCity,broad,distantProvince],style:{ fillColor:'#e3bd4f' } }],
        ['__unowned__',{ features:[neutral],style:{ fillColor:'#bbb' } }]
    ]));
    assert.deepEqual(Array.from(result.features, f=>f.id), ['neutral','broad','distant-province','border-city']);
    assert.equal(result.styles.get(borderCity).fillColor,'#e3bd4f');
    for (const owned of [broad, distantProvince, borderCity]) {
        assert.equal(result.styles.get(owned).fillOpacity, 1);
        assert.equal(result.styles.get(owned).stroke, false);
    }
    const controls = fs.readFileSync(require.resolve('../public/assets/map-controls.css'), 'utf8');
    const paneOpacity = controls.match(/html\[data-map-performance="lite"\] \.leaflet-territory-pane\s*\{[^}]*opacity:\s*([\d.]+)/);
    assert.ok(paneOpacity);
    assert.equal(Number(paneOpacity[1]), 0.45);
    assert.ok(Math.abs(result.styles.get(neutral).fillOpacity * Number(paneOpacity[1]) - 0.18) < 1e-10);
});

test('switching renderers removes stale territory paths and canvases without removing other map layers', () => {
    class Path {
        constructor(pane) { this.options = { pane }; }
    }
    class Renderer {
        constructor(pane) { this.options = { pane }; }
    }
    const territory = new Path('territoryPane');
    const fallbackRenderer = new Renderer('territoryPane');
    const activeRenderer = new Renderer('territoryPane');
    const river = new Path('riverPane');
    const marker = { options: { pane: 'territoryPane' } };
    const removed = [];
    let groupCleared = false;
    const context = vm.createContext({
        L: { Path, Renderer },
        territoryLayerGroup: { clearLayers() { groupCleared = true; } },
        map: {
            eachLayer(callback) { [fallbackRenderer, activeRenderer, river, territory, marker].forEach(callback); },
            removeLayer(layer) { removed.push(layer); },
        },
        window: { _territoryRenderers: [activeRenderer] },
    });
    vm.runInContext(section('function clearLeafletTerritoryRender(', 'function territoryIntersectsView('), context);
    context.clearLeafletTerritoryRender();
    assert.equal(groupCleared, true);
    assert.deepEqual(removed, [territory, fallbackRenderer, activeRenderer]);
    assert.equal(context.window._territoryRenderers.length, 0);
});
