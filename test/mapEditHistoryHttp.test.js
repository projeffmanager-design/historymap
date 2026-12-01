'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {appFixture}=require('./helpers/mapHistoryApp');
test('real authenticated marker save, history comparison and restoration work through HTTP',async()=>{
 const f=appFixture(),server=f.app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const base='http://127.0.0.1:'+server.address().port;
 const request=(path,init={})=>fetch(base+path,{...init,headers:{Authorization:'Bearer '+f.token,'Content-Type':'application/json',...init.headers}});
 try{
  const saved=await request('/api/castle/'+f.marker._id,{method:'PUT',headers:{'If-Match':'"v0"'},body:JSON.stringify({desc:'새 설명'})});assert.equal(saved.status,200);assert.equal(saved.headers.get('X-Edit-Revision'),'1');assert.equal((await saved.json()).castle.desc,'새 설명');
  const listed=await(await request('/api/edit-history/marker/'+f.marker._id)).json();assert.equal(listed.items.length,1);const row=listed.items[0],path='/api/edit-history/marker/'+f.marker._id+'/'+row._id;
  const detail=await(await request(path)).json();assert.equal(detail.selected.before.desc,'변경 전 원문 설명');assert.equal(detail.selected.after.desc,'새 설명');
  const denied=await request(path+'/restore',{method:'POST',headers:{Authorization:'Bearer '+f.tokenFor('사관')},body:JSON.stringify({side:'before',expected:detail.current})});assert.equal(denied.status,403);
  const restored=await request(path+'/restore',{method:'POST',body:JSON.stringify({side:'before',expected:detail.current})});assert.equal(restored.status,200);assert.equal((await restored.json()).documents[0].document._editRevision,2);
  const stale=await request('/api/castle/'+f.marker._id,{method:'PUT',headers:{'If-Match':'"v1"'},body:JSON.stringify({desc:'지나간 편집 내용'})});assert.equal(stale.status,409);assert.match((await stale.json()).message,/먼저 수정/);
  const fresh=await(await request('/api/castle/'+f.marker._id)).json();assert.equal(fresh.desc,'변경 전 원문 설명');assert.equal(fresh._editRevision,2);
  const unauthorized=await fetch(base+'/api/edit-history/marker/'+f.marker._id);assert.equal(unauthorized.status,401);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
