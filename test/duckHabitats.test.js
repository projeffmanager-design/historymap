const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { ObjectId } = require('mongodb');
const habitats = require('../lib/duckHabitats');
const presentation = require('../public/duck-habitats');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('catalog identifies scope, time, approximate coordinates and sources for all eight habitats', () => {
  assert.equal(habitats.catalog.length, 8);
  assert.equal(new Set(habitats.catalog.map(d => d._id)).size, 8);
  for (const d of habitats.catalog) {
    assert.match(d._id, /^[a-f0-9]{24}$/);
    assert.equal(d.evidence_period, 'modern');
    assert.equal(d.coordinate_precision, 'approx');
    assert.ok(d.lat >= 18 && d.lat <= 54 && d.lng >= 73 && d.lng <= 135);
    assert.ok(d.population_count > 0 && d.population_scope && d.survey_period && d.population_note);
    assert.ok(d.sources.length > 0);
    d.sources.forEach(s => assert.equal(new URL(s.url).protocol, 'https:'));
    const popup = presentation.popup(d);
    assert.ok(popup.includes(presentation.quantity(d)));
    assert.ok(popup.includes(d.survey_period));
    assert.match(popup, /현대 관측 참고/);
    assert.match(popup, /역사 연도의 개체수가 아닌 현대 자료/);
  }
});

test('population rendering distinguishes missing, zero, cumulative and single-species counts', () => {
  assert.equal(presentation.quantity({}), '미확인');
  assert.equal(presentation.quantity({ population_count: null }), '미확인');
  assert.equal(presentation.quantity({ population_count: 0 }), '0 마리');
  const poyang = habitats.catalog.find(d => d.name === 'Poyang Lake');
  assert.equal(presentation.quantity(poyang), '5,109 마리·회');
  assert.match(presentation.popup(poyang), /누적 관측/);
  assert.equal(presentation.quantity(habitats.catalog.find(d => d.name === 'Baiyangdian')), '378 마리');
  const unsafe = presentation.popup({ name_ko:'<img src=x onerror=alert(1)>', sources:[{title:'bad',url:'javascript:alert(1)'},{title:'<script>',url:'https://example.org/" onclick="alert(1)'}] });
  assert.ok(!unsafe.includes('<img'));
  assert.ok(!unsafe.includes('href="javascript:'));
  assert.ok(unsafe.includes('&lt;script&gt;'));
  assert.ok(unsafe.includes('&quot;'));
});

function resourceRoutes() {
  const documents = new Map();
  const routes = new Map();
  const guard = () => {};
  const col = {
    find(filter) { return { toArray: async () => [...documents.values()].filter(d => !filter.resource_type || filter.resource_type.$in.includes(d.resource_type)) }; },
    async updateOne(filter, update, options) {
      const id = String(filter._id), prev = documents.get(id);
      if (!prev && !options.upsert) return;
      documents.set(id, { ...(prev || { _id: filter._id, ...update.$setOnInsert }), ...update.$set });
    },
    async deleteOne(filter) { documents.delete(String(filter._id)); }
  };
  const app = {};
  for (const method of ['get','post','put','delete']) app[method] = (url, ...handlers) => routes.set(method + ' ' + url, handlers);
  const block = source.slice(source.indexOf("app.get('/api/resources',"), source.indexOf('// ═══ /api/crops'));
  vm.runInNewContext(block, { app, collections:{countries:{s:{db:{collection:() => col}}}}, require, verifyAdmin:guard, console, ...habitats });
  async function call(method, id, body, type) {
    const handlers = routes.get(method + ' /api/resources' + (id ? '/:id' : ''));
    if (method !== 'get') assert.equal(handlers[0], guard, 'writes keep the admin guard');
    let status = 200, data;
    const res = { status(n) {status=n; return this;}, json(d) {data=JSON.parse(JSON.stringify(d));return this;} };
    await handlers.at(-1)({query:{type},params:{id},body}, res);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  }
  return { call, documents };
}

test('actual resource routes merge defaults, retain edits and persist deletion without affecting other resources', async () => {
  const {call, documents} = resourceRoutes();
  const id = habitats.catalog[0]._id;
  const horseId = new ObjectId();
  documents.set(String(horseId), {_id:horseId,resource_type:'horse',name:'Existing horse'});
  assert.equal((await call('get',null,null,'duck')).length,8);
  assert.equal((await call('get',null,null,'horse')).length,1);
  assert.equal((await call('get')).length,9);
  await call('put',id,{name_ko:'수정한 서식지'});
  await call('put',id,{description:'추가 조사'});
  let record = (await call('get',null,null,'duck')).find(d => d._id === id);
  assert.equal(record.name_ko,'수정한 서식지');
  assert.equal(record.description,'추가 조사');
  assert.equal(record.population_count,13000);
  await call('delete',id);
  assert.equal((await call('get',null,null,'duck')).length,7);
  assert.equal((await call('get')).length,8);
  assert.ok(documents.get(id).catalog_deleted);
  await call('put',id,{description:'복원'});
  assert.equal((await call('get',null,null,'duck')).length,8);
  await call('delete',String(horseId));
  assert.equal((await call('get',null,null,'horse')).length,0);
});

test('existing animal toggle fetches ducks, creates duck icons/popups and reloads visible data after an edit', async () => {
  const js = fs.readFileSync(path.join(root,'public/assets/generated/map-scripts.eb32f757b6b4.js'),'utf8');
  const start = js.indexOf('(function()', js.indexOf('// 🐎 말 산지 레이어'));
  const block = js.slice(start,js.indexOf('// ================================================================\n// [SALT]',start));
  let rows = habitats.catalog, requested, rendered = [], refreshes = 0;
  const window = {map:{removeLayer(){}}, DuckHabitats:presentation, _refresh3dResources(){refreshes++;}};
  const storage = {getItem:() => ''};
  const L = {
    layerGroup:() => ({addTo(){return this;}}), divIcon:options => options,
    marker:(coords,options) => ({bindPopup(html){rendered.push({coords,options,html});return this;},addTo(){return this;}})
  };
  vm.runInNewContext(block, {window,L,console,localStorage:storage,sessionStorage:storage,document:{getElementById:() => null},fetch:async url => {requested=url;return {ok:true,json:async () => rows};}});
  await window.toggleHorse();
  assert.match(requested,/camel,duck/);
  assert.equal(rendered.length,8);
  assert.ok(rendered.every(d => d.options.icon.html.includes('🦆') && d.html.includes('현대 관측 참고')));
  assert.equal(window._resourceData.horse[0]._emoji,'🦆');
  rows = habitats.catalog.slice(1);
  rendered = [];
  await window.reloadAnimalHabitats();
  assert.equal(rendered.length,7);
  assert.equal(window._resourceData.horse.length,7);
  assert.equal(refreshes,2);
  await window.toggleHorse();
  assert.equal(window._resourceData.horse,undefined);
});

test('main globe renders clickable duck icons with quantity, date and source popup', () => {
  const block = html.slice(html.indexOf('window._3dResourceMarkers ='),html.indexOf('window.rlbToggle ='));
  const elements = [], popups = [];
  const window = {_is3dMode:true,mlMap3d:{getZoom:() => 6},_resourceData:{horse:habitats.catalog.map(d => ({...d,_resType:'horse',_emoji:'🦆'}))},DuckHabitats:presentation};
  class Marker { constructor(options){elements.push(options.element);}setLngLat(){return this;}addTo(){return this;}remove(){} }
  class Popup { constructor(options){this.options=options;popups.push(this);}setLngLat(){return this;}setHTML(html){this.html=html;return this;}addTo(){return this;}on(){return this;}remove(){} }
  const document = {createElement:() => ({style:{},addEventListener(name,fn){this[name]=fn;}})};
  vm.runInNewContext(block,{window,document,maplibregl:{Marker,Popup},console});
  window._refresh3dResources();
  assert.equal(elements.length,8);
  elements.forEach((el,i) => {
    assert.match(el.innerHTML,/🦆/);
    assert.match(el.title,/현대 관측 참고/);
    el.click({stopPropagation(){}});
    assert.equal(popups[i].html,presentation.popup(habitats.catalog[i]));
    assert.equal(popups[i].options.maxWidth,'340px');
  });
  assert.ok(html.indexOf('/public/duck-habitats.js') < html.indexOf('/public/assets/generated/map-scripts.eb32f757b6b4.js'));
});
