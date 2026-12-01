/* Local edit recovery. This module never writes to the application server. */
(function(root,factory){
 'use strict';
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.EditDrafts=api;
})(typeof window!=='undefined'?window:globalThis,function(){
 'use strict';
 const clone=value=>JSON.parse(JSON.stringify(value));
 function indexedStore(indexedDB){
  let opened;
  const db=()=>opened||=(new Promise((resolve,reject)=>{
   const request=indexedDB.open('koreahistory-edit-drafts',1);
   request.onupgradeneeded=()=>{const store=request.result.createObjectStore('drafts',{keyPath:'key'});store.createIndex('owner','owner');};
   request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);request.onblocked=()=>reject(new Error('다른 창에서 임시 저장소를 사용 중입니다.'));
  }));
  const run=async(mode,action)=>{const connection=await db();return new Promise((resolve,reject)=>{const tx=connection.transaction('drafts',mode);let request;try{request=action(tx.objectStore('drafts'));}catch(error){reject(error);return;}tx.oncomplete=()=>resolve(request?.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('임시 저장이 중단되었습니다.'));});};
  return {list:owner=>run('readonly',store=>store.index('owner').getAll(owner)),put:record=>run('readwrite',store=>store.put(record)),remove:key=>run('readwrite',store=>store.delete(key))};
 }
 function createManager(options){
  const sessions=new Map(),pendingWrites=new Set(),store=options.store,owner=()=>String(options.getOwner?.()||''),now=options.now||Date.now;
  const schedule=options.setTimeout||setTimeout,cancel=options.clearTimeout||clearTimeout;
  const changed=()=>options.onListChanged?.();
  async function list(){const user=owner();if(!user)return [];const records=await store.list(user);return owner()===user?records.filter(record=>record.schema===1&&record.owner===user).sort((a,b)=>b.updatedAt-a.updatedAt):[];}
  function begin(config){
   const user=owner();if(!user)return null;
   sessions.get(config.kind)?.close();
   const id=String(config.id||'new'),key=JSON.stringify([user,config.kind,id,options.tabId,globalThis.crypto?.randomUUID?.() || Math.random()]);
   const baseline=JSON.stringify(config.capture()),session={key,kind:config.kind,id,owner:user,baseline,pending:null,dirty:false,revision:0,closed:false,queue:Promise.resolve(),timer:null,recovered:null};
   sessions.set(config.kind,session);
   const valid=()=>!session.closed&&owner()===user&&sessions.get(config.kind)===session;
   const report=(state,message)=>{session.state=state;session.message=message;config.onState?.(session);};
   const failed=error=>{report('error','⚠️ 이 브라우저 임시 저장 실패 · 편집 내용을 별도로 보관하세요.');options.onError?.(error);return false;};
   session.ready=(async()=>{try{
    const records=await list();if(owner()!==user)return;
    session.pending=records.find(record=>record.kind===config.kind&&record.id===id&&JSON.stringify(record.data)!==baseline)||null;
    if(!valid())return;
    if(session.pending)report('recover','복구할 임시본이 있습니다. 서버에는 아직 저장되지 않은 작업입니다.');
    else {report('clean','이 브라우저에 자동 임시 저장 · 서버 저장은 별도입니다.');if(config.initialDirty)session.change();}
   }catch(error){session.loadFailed=true;if(valid())failed(error);}})();
   session.flush=function(snapshot){
    cancel(session.timer);session.timer=null;
    const data=snapshot===undefined?clone(config.capture()):snapshot;const revision=session.revision;
    session.queue=session.queue.catch(()=>{}).then(async()=>{
     await session.ready;if(owner()!==user||session.loadFailed)return false;
     const serialized=JSON.stringify(data);
     if(serialized===baseline&&!config.initialDirty){await store.remove(key);session.dirty=session.revision!==revision;if(valid()&&!session.dirty)report('clean','수정 내용 없음 · 서버 저장본과 같습니다.');changed();return true;}
     const record={schema:1,key,owner:user,kind:config.kind,id,title:String(config.title||id),baseVersion:config.baseVersion||null,updatedAt:now(),data};
     try{await store.put(record);session.dirty=session.revision!==revision;if(valid()&&session.dirty)report('dirty','추가 수정 내용을 임시 저장 중… · 서버 저장 전');else if(valid())report('saved',(session.pending?'💾 현재 입력은 별도 임시 저장됨 · 이전 임시본도 복구할 수 있습니다. · ':'💾 이 브라우저에 임시 저장됨 · ')+new Date(record.updatedAt).toLocaleTimeString('ko-KR')+' · 서버 저장 전');changed();return true;}catch(error){return failed(error);}
    }).catch(failed);const writing=session.queue;pendingWrites.add(writing);writing.then(()=>pendingWrites.delete(writing),()=>pendingWrites.delete(writing));return writing;
   };
   session.change=function(){if(!valid())return;session.dirty=true;session.revision++;if(!session.pending)report('dirty','임시 저장 중… · 서버 저장 전');cancel(session.timer);session.timer=schedule(()=>session.flush(),options.delay??450);};
   session.restore=async function(){
    const record=session.pending;if(!record||!valid())return false;
    if(session.dirty&&options.confirm&&!options.confirm('현재 입력 내용을 임시본으로 바꿀까요?'))return false;
    try{if(await config.restore(clone(record.data),record)===false||!valid())return false;
     session.recovered=record.key;session.pending=null;session.dirty=true;
     await session.flush();return true;
    }catch(error){failed(error);return false;}
   };
   session.discard=async function(){if(!valid()||!session.pending)return;await store.remove(session.pending.key);session.pending=null;changed();report('clean','이전 임시본 삭제됨 · 현재 입력 내용은 유지됩니다.');if(session.dirty)session.change();};
   session.checkpoint=()=>JSON.stringify(config.capture());
   session.committed=async function(expected){
    if(expected!==undefined&&session.checkpoint()!==expected){await session.close();return false;}
    cancel(session.timer);session.closed=true;config.onClose?.();if(sessions.get(config.kind)===session)sessions.delete(config.kind);
    await session.queue.catch(()=>{});try{await store.remove(key);if(session.recovered&&session.recovered!==key)await store.remove(session.recovered);}catch(error){options.onError?.(error);}changed();
   };
   session.close=function(){if(session.closed)return session.queue;const snapshot=clone(config.capture());session.flush(snapshot);session.closed=true;cancel(session.timer);config.onClose?.();if(sessions.get(config.kind)===session)sessions.delete(config.kind);return session.queue;};
   return session;
  }
  return {begin,list,hasPending:()=>pendingWrites.size>0||[...sessions.values()].some(session=>session.dirty),get:kind=>sessions.get(kind),checkpoint:kind=>sessions.get(kind)?.checkpoint(),change:kind=>sessions.get(kind)?.change(),flush:kind=>sessions.get(kind)?.flush(),close:kind=>sessions.get(kind)?.close(),committed:(kind,expected)=>sessions.get(kind)?.committed(expected),flushAll:()=>Promise.all([...sessions.values()].map(s=>s.flush())),store};
 }
 function browser(options){
  const document=options.document||window.document,host=options.window||window;
  const tabId=host.crypto?.randomUUID?.() || String(Date.now())+Math.random();
  const openers=new Map();let launcher;
  const manager=createManager({store:options.store||indexedStore(host.indexedDB),getOwner:options.getOwner,tabId,confirm:message=>host.confirm(message),onListChanged:()=>{if(launcher?.dataset.open==='true')showList();}});
  const begin=manager.begin;
  manager.begin=config=>{
   let bar,status,restoreButton,discardButton;
   if(config.container){
    bar=document.createElement('div');bar.className='edit-draft-status';bar.style.cssText='padding:8px;margin:6px 0;background:#142431;border:1px solid #566f7d;border-radius:5px;color:#b9d7df;font:12px/1.6 system-ui;flex-basis:100%;';
    status=document.createElement('span');status.setAttribute('role','status');bar.appendChild(status);
    restoreButton=document.createElement('button');restoreButton.type='button';restoreButton.textContent='복구';restoreButton.hidden=true;restoreButton.style.display='none';restoreButton.style.marginLeft='8px';bar.appendChild(restoreButton);
    discardButton=document.createElement('button');discardButton.type='button';discardButton.textContent='이 임시본 삭제';discardButton.hidden=true;discardButton.style.display='none';bar.appendChild(discardButton);
    config.container.prepend(bar);
   }
   const state=config.onState,close=config.onClose;
   const session=begin({...config,onState:s=>{if(status){status.textContent=s.message+(s.pending&&config.baseVersion&&s.pending.baseVersion&&String(config.baseVersion)!==String(s.pending.baseVersion)?' ⚠️ 서버 원본이 변경되었습니다. 복구 후 내용을 비교하세요.':'');restoreButton.hidden=discardButton.hidden=!s.pending;restoreButton.style.display=discardButton.style.display=s.pending?'inline-block':'none';}state?.(s);},onClose:()=>{bar?.remove();close?.();}});
   if(!session){bar?.remove();return null;}
   if(restoreButton)restoreButton.onclick=()=>session.restore();if(discardButton)discardButton.onclick=()=>session.discard();
   if(config.container){const listener=event=>{if(!bar?.contains(event.target))session.change();};const observer=new host.MutationObserver(records=>{if(records.some(record=>!bar?.contains(record.target)&&[...record.addedNodes,...record.removedNodes].some(node=>node!==bar)))session.change();});observer.observe(config.container,{childList:true,subtree:true});['input','change','click'].forEach(type=>config.container.addEventListener(type,listener));const onClose=config.onClose;config.onClose=()=>{['input','change','click'].forEach(type=>config.container.removeEventListener(type,listener));onClose?.();};
    // Keep cleanup on the actual session closure, rather than the copied configuration.
    const previous=session.close;session.close=()=>{observer.disconnect();['input','change','click'].forEach(type=>config.container.removeEventListener(type,listener));return previous();};const committed=session.committed;session.committed=()=>{observer.disconnect();['input','change','click'].forEach(type=>config.container.removeEventListener(type,listener));return committed();};}
   return session;
  };
  async function showList(){
   if(!launcher)return;launcher.dataset.open='true';let panel=document.getElementById('edit-draft-list');if(!panel){panel=document.createElement('div');panel.id='edit-draft-list';panel.style.cssText='position:fixed;bottom:115px;left:12px;width:340px;max-width:90vw;max-height:65vh;overflow:auto;padding:12px;background:#172732;border:1px solid #a58b4b;border-radius:7px;z-index:11000;color:#e1e9ec;font:13px/1.6 system-ui;';document.body.appendChild(panel);}panel.replaceChildren();
   const heading=document.createElement('strong');heading.textContent='이 브라우저의 복구할 작업';panel.appendChild(heading);const close=document.createElement('button');close.textContent='닫기';close.onclick=()=>{panel.remove();launcher.dataset.open='false';};panel.appendChild(close);
   const note=document.createElement('p');note.textContent='이 계정과 현재 사이트의 임시본입니다. 복구해도 서버에는 자동 저장되지 않습니다.';panel.appendChild(note);
   try{const records=await manager.list();if(!panel.isConnected)return;
    if(!records.length){const empty=document.createElement('p');empty.textContent=options.getOwner()?'복구할 임시본이 없습니다.':'편집 계정으로 로그인하면 작업을 확인할 수 있습니다.';panel.appendChild(empty);}
    records.forEach(record=>{const row=document.createElement('div');row.style.cssText='padding:8px 0;border-top:1px solid #455662';const title=document.createElement('div');title.textContent=record.title+' · '+new Date(record.updatedAt).toLocaleString('ko-KR');row.appendChild(title);const open=document.createElement('button');open.textContent='작업 열기';open.onclick=async()=>{try{const opener=openers.get(record.kind);if(!opener)throw Error('이 작업의 편집기를 먼저 열어 주세요.');await opener(record);panel.remove();launcher.dataset.open='false';}catch(error){note.textContent=error.message;}};row.appendChild(open);const remove=document.createElement('button');remove.textContent='임시본 삭제';remove.onclick=async()=>{if(!host.confirm('이 임시본을 삭제할까요? 서버 데이터는 그대로입니다.'))return;await manager.store.remove(record.key);showList();};row.appendChild(remove);panel.appendChild(row);});
   }catch(error){note.textContent='임시 저장소를 열지 못했습니다. 브라우저 저장 공간 설정을 확인하세요.';}
  }
  launcher=document.createElement('button');launcher.type='button';launcher.id='edit-draft-launcher';launcher.textContent='💾 작업 복구';launcher.style.cssText='position:fixed;left:12px;bottom:76px;z-index:10010;background:#1d3341;color:#dbd3a2;border:1px solid #8c7949;border-radius:5px;padding:7px 10px;font:12px system-ui;';launcher.onclick=()=>launcher.dataset.open==='true'?(document.getElementById('edit-draft-list')?.remove(),launcher.dataset.open='false'):showList();document.body.appendChild(launcher);
  manager.register=(kind,open)=>openers.set(kind,open);manager.showList=showList;
  host.addEventListener('beforeunload',event=>{if(manager.hasPending()){manager.flushAll();event.preventDefault();event.returnValue='';}});
  host.addEventListener('pagehide',()=>manager.flushAll());document.addEventListener('visibilitychange',()=>{if(document.hidden)manager.flushAll();});
  return manager;
 }
 return {indexedStore,createManager,browser};
});
