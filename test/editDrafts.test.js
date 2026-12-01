'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createManager}=require('../public/edit-drafts');
function fixture(options={}){
 const records=options.records||new Map();let user=options.owner||'alice',time=1,sequence=0;
 const timers=new Map(),events=[],errors=[];
 const store={async list(owner){if(options.failRead)throw Error('storage unavailable');return [...records.values()].filter(r=>r.owner===owner).map(value=>structuredClone(value));},async put(record){if(options.failWrite)throw Error('quota');if(options.gate)await options.gate;records.set(record.key,structuredClone(record));},async remove(key){records.delete(key);}};
 const manager=createManager({store,getOwner:()=>user,tabId:options.tabId||'tab-one',now:()=>++time,setTimeout:callback=>{timers.set(++sequence,callback);return sequence;},clearTimeout:id=>timers.delete(id),onError:error=>errors.push(error),confirm:()=>true});
 let content={text:'server',image:'',geometry:{type:'LineString',coordinates:[[1,2],[3,4]]}};
 const config={kind:'marker',id:'id-one',title:'대마도',baseVersion:'v1',capture:()=>content,restore:data=>{content=data;},onState:s=>events.push(s.state)};
 const start=extra=>manager.begin({...config,...extra});
 return {manager,start,records,events,errors,timers,store,owner:value=>{user=value;},get content(){return content;},edit(value){content={...content,...value};},async tick(){const tasks=[...timers.values()];timers.clear();for(const fn of tasks)await fn();}};
}
test('drafts retain pasted image data and every geometry branch without writing before input',async()=>{
 const f=fixture(),s=f.start();await s.ready;assert.equal(f.records.size,0);
 f.edit({text:'edited',image:'data:image/png;base64,abc',geometry:{type:'MultiLineString',coordinates:[[[1,2],[3,4]],[[5,6],[7,8]]]}});s.change();await f.tick();
 const saved=[...f.records.values()][0];assert.deepEqual(saved.data,f.content);assert.equal(saved.owner,'alice');assert.equal(s.state,'saved');
});
test('reload offers recovery, retains the server baseline, and only restores on explicit action',async()=>{
 const records=new Map(),f=fixture({records});const s=f.start();await s.ready;f.edit({text:'my research'});s.change();await f.tick();s.close();await s.queue;
 const next=fixture({records}),r=next.start();await r.ready;assert.equal(next.content.text,'server');assert.equal(r.state,'recover');
 await r.restore();assert.equal(next.content.text,'my research');assert.equal(r.pending,null);assert.equal([...records.values()][0].baseVersion,'v1');
 await r.committed();assert.equal(records.size,0);
});
test('other accounts and other objects never receive an unrelated recovery draft',async()=>{
 const f=fixture(),s=f.start();await s.ready;f.edit({text:'private work'});await s.flush();await s.close();
 const bob=fixture({records:f.records,owner:'bob'}),b=bob.start();await b.ready;assert.equal(b.pending,null);assert.deepEqual(await bob.manager.list(),[]);
 const other=fixture({records:f.records}),r=other.start({id:'other'});await r.ready;assert.equal(r.pending,null);
});
test('two tabs keep independent draft branches and saving one never removes the other',async()=>{
 const records=new Map(),a=fixture({records}),b=fixture({records,tabId:'two'});const sa=a.start(),sb=b.start();await Promise.all([sa.ready,sb.ready]);
 a.edit({text:'A'});b.edit({text:'B'});await Promise.all([sa.flush(),sb.flush()]);assert.equal(records.size,2);
 await sa.committed();assert.equal(records.size,1);assert.equal([...records.values()][0].data.text,'B');
});
test('quota failure is visible and never reports a draft as stored',async()=>{
 const f=fixture({failWrite:true}),s=f.start();await s.ready;f.edit({text:'must retain'});assert.equal(await s.flush(),false);assert.equal(s.state,'error');assert.equal(f.content.text,'must retain');assert.equal(f.records.size,0);
});
test('closing during initial storage read does not overwrite an older recovery draft',async()=>{
 const f=fixture(),s=f.start();await s.ready;f.edit({text:'important'});await s.flush();await s.close();
 const next=fixture({records:f.records}),r=next.start();next.edit({text:'new accidental edit'});await r.close();assert.equal([...f.records.values()][0].data.text,'important');
});
test('server confirmation waits for pending local writes before deleting the saved draft',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;});const f=fixture({gate}),s=f.start();await s.ready;f.edit({text:'saved to server'});const writing=s.flush();
 await Promise.resolve();const committed=s.committed();release();await Promise.all([writing,committed]);assert.equal(f.records.size,0);assert.equal(f.manager.get('marker'),undefined);
});
test('an account switch during editing cannot save or restore the preceding account draft',async()=>{
 const f=fixture(),s=f.start();await s.ready;f.edit({text:'alice'});f.owner('bob');assert.equal(await s.flush(),false);assert.equal(f.records.size,0);assert.equal(await s.restore(),false);
});
test('reverting to server values removes the current local draft',async()=>{
 const f=fixture(),s=f.start();await s.ready;f.edit({text:'change'});await s.flush();assert.equal(f.records.size,1);f.edit({text:'server'});await s.flush();assert.equal(f.records.size,0);
});
test('switching editors snapshots the previous object before fields are replaced',async()=>{
 const f=fixture(),s=f.start();await s.ready;f.edit({text:'previous object'});s.close();f.edit({text:'next object'});const next=f.start({id:'next'});await Promise.all([s.queue,next.ready]);assert.equal([...f.records.values()][0].data.text,'previous object');
});

test('typing before choosing recovery stores a separate branch and preserves both versions',async()=>{
 const records=new Map(),first=fixture({records}),s=first.start();await s.ready;first.edit({text:'older unsaved research'});await s.flush();await s.close();
 const second=fixture({records}),next=second.start();await next.ready;assert.ok(next.pending);second.edit({text:'new research'});next.change();await second.tick();
 assert.deepEqual([...records.values()].map(r=>r.data.text).sort(),['new research','older unsaved research']);assert.ok(next.pending);
});

test('recovery launcher opens the real marker editor with a freshly fetched server record',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const start=source.indexOf('    const localEditDrafts ='),end=source.indexOf('    // ── 설명 에디터 헬퍼',start),openers=new Map(),opened=[];
 assert.match(source,/window\.openCastleForm = function\(id\)/);
 const fresh={_id:'marker-id',name:'fresh server record',desc:'server'},castles=[{_id:'marker-id',name:'stale'}];
 const manager={register:(kind,fn)=>openers.set(kind,fn)};
 const context=vm.createContext({window:{EditDrafts:{browser:()=>manager},openCastleForm:id=>opened.push(id)},document:{getElementById:()=>null},currentUser:{role:'admin',username:'alice'},canEditObjects:()=>true,castles,
  API_BASE_URL:'/api',token:'test',fetch:async url=>{assert.equal(url,'/api/castle/marker-id');return {ok:true,json:async()=>fresh};}});
 vm.runInContext(source.slice(start,end),context);await openers.get('marker')({id:'marker-id'});
 assert.deepEqual(opened,['marker-id']);assert.equal(castles[0],fresh);
});

test('marker draft reads history values from inputs rather than identically named field containers',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'),'utf8');
 const start=source.indexOf('    function captureMarkerDraft()'),end=source.indexOf('    function restoreMarkerDraft(',start);
 const values={'input.history-name':'개경','input.history-country-id':'goryeo','input.history-start-year':'918','input.history-start-month':'1','input.history-end-year':'1392','input.history-end-month':'7','select.history-place-type':'capital','textarea.history-notes':'사료 근거'};
 const row={dataset:{historyId:'history-id'},_linkedRecords:[{id:'source-id',type:'source'}],querySelector:selector=>selector in values?{value:values[selector]}:{}};
 const ctx=vm.createContext({captureEditDraftFields:()=>({fields:{},editors:{}}),addCastleForm:{},markerTypeSelector:{querySelector:()=>({dataset:{type:'normal'}})},document:{querySelectorAll:()=>[row]},collectPathData:()=>[]});
 vm.runInContext(source.slice(start,end),ctx);const record=ctx.captureMarkerDraft().history[0];assert.equal(record.name,'개경');assert.equal(record.start_year,'918');assert.equal(record.place_type,'capital');assert.equal(record.linked_records[0].id,'source-id');
});

test('an older in-flight write cannot mark newer keystrokes as safely stored',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;});const f=fixture({gate}),s=f.start();await s.ready;f.edit({text:'A'});s.change();const first=s.flush();await Promise.resolve();f.edit({text:'B'});s.change();release();await first;assert.equal(s.dirty,true);assert.equal(f.manager.hasPending(),true);await f.tick();assert.equal([...f.records.values()][0].data.text,'B');assert.equal(s.dirty,false);
});

test('a failed recovery lookup never overwrites an unknown existing draft',async()=>{
 const f=fixture({failRead:true}),s=f.start();await s.ready;assert.equal(s.state,'error');f.edit({text:'current edit'});assert.equal(await s.flush(),false);assert.equal(f.records.size,0);
});

test('typing while server save is in flight retains the newer draft after the older payload is confirmed',async()=>{
 const f=fixture(),s=f.start();await s.ready;f.edit({text:'submitted to server'});s.change();const submitted=s.checkpoint();f.edit({text:'typed after submitting'});s.change();assert.equal(await s.committed(submitted),false);assert.equal([...f.records.values()][0].data.text,'typed after submitting');
});
