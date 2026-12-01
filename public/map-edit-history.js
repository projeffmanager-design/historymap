/* Revision-aware saves and server-backed map change history. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MapEditHistory=api;})(typeof window!=='undefined'?window:globalThis,function(){
'use strict';
const kinds={castle:'marker',drawings:'drawing','natural-features':'natural',territories:'territory'};
function createVersionClient({fetch,origin,onConflict=()=>{}}){
 const versions=new Map(),editing=new Map(),key=(kind,id)=>kind+':'+String(id);
 function track(kind,record,pin=false){if(!record||!(record._id||record.id))return;const id=String(record._id?.$oid||record._id||record.id),value=Number.isSafeInteger(record._editRevision)?record._editRevision:0,k=key(kind,id);if(pin||!versions.has(k)||value>=versions.get(k))versions.set(k,value);if(pin)editing.set(k,value);}
 const version=(kind,id)=>editing.get(key(kind,id))??versions.get(key(kind,id));
 function remember(kind,payload){if(Array.isArray(payload))payload.forEach(item=>track(kind,item));else if(payload&&typeof payload==='object'){track(kind,payload);for(const name of ['castle','drawing','territory','feature','castles','drawings','territories','features'])if(payload[name])remember(kind,payload[name]);}}
 async function wrapped(input,init={}){
  const url=new URL(typeof input==='string'?input:input.url,origin);if(url.origin!==origin)return fetch(input,init);
  const match=url.pathname.match(/^\/api\/(castle|drawings|natural-features|territories)(?:\/([a-f0-9]{24})(?:\/(hidden|simplify))?)?$/i),shared=url.pathname==='/api/territories/shared-boundary';
  if(!match&&!shared)return fetch(input,init);
  const method=String(init.method||input?.method||'GET').toUpperCase(),kind=match&&kinds[match[1]],id=match?.[2],headers=new Headers(init.headers||input?.headers||{});let options={...init,headers};
  if((method==='PUT'||method==='PATCH'||(method==='POST'&&match?.[3]))&&id&&!headers.has('If-Match')){const value=version(kind,id);if(value!==undefined)headers.set('If-Match','"v'+value+'"');}
  if(shared&&method==='PUT'&&typeof init.body==='string'){
   const body=JSON.parse(init.body);if(Array.isArray(body.updates))body.updates=body.updates.map(item=>({...item,_expectedRevision:item._expectedRevision??version('territory',item.id)}));options.body=JSON.stringify(body);
  }
  const response=await fetch(input,options),header=response.headers?.get('X-Edit-Revision');
  if(response.ok&&id&&header!==null&&header!==undefined&&/^\d+$/.test(header)){versions.set(key(kind,id),Number(header));editing.set(key(kind,id),Number(header));}
  if(response.status===409||response.status===428)onConflict();
  const json=response.json.bind(response),text=response.text.bind(response);
  response.json=async()=>{const payload=await json();if(response.ok){if(kind)remember(kind,payload);if(shared)for(const item of payload.revisions||[]){versions.set(key(item.kind,item.id),item.revision);editing.set(key(item.kind,item.id),item.revision);}}return payload;};
  response.text=async()=>{const value=await text();if(response.ok&&kind){try{remember(kind,JSON.parse(value));}catch(_){}}return value;};
  return response;
 }
 return {fetch:wrapped,track,version,remember};
}
const labels={name:'이름',name_ko:'한국어 이름',name_en:'다른 이름',desc:'설명',photo:'이미지',video_url:'동영상',lat:'위도',lng:'경도',history:'장소 역사',country_id:'소속 국가',geometry:'경계·강 좌표',geojson:'도형 좌표',bbox:'영역 범위',hidden:'지도 숨김',river_boundaries:'강 경계 연결',territory_boundaries:'영토 경계 연결',start_year:'시작 연도',end_year:'종료 연도',built_year:'시작 연도',destroyed_year:'종료 연도',createdBy:'기여자',color:'색상',line_width:'선 굵기'};
function geometryOf(state){const value=state?.geometry||state?.geojson;if(value?.type==='Feature')return value.geometry;if(value?.type==='FeatureCollection')return value;if(!value&&state?.lat!==null&&state?.lng!==null&&Number.isFinite(Number(state?.lat))&&Number.isFinite(Number(state?.lng)))return {type:'Point',coordinates:[Number(state.lng),Number(state.lat)]};return value;}
function features(geometry,properties){if(!geometry)return [];if(geometry.type==='FeatureCollection')return geometry.features.flatMap(f=>features(f.geometry,properties));return [{type:'Feature',properties,geometry}];}
function install(host){
 const document=host.document,client=createVersionClient({fetch:host.fetch.bind(host),origin:host.location.origin});host.fetch=client.fetch;
 let settings={},panel=null,overlayMap=null,request=0,detailRequest=0;
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
 const button=(text,fn)=>{const node=el('button',text);node.type='button';node.onclick=fn;node.style.cssText='padding:6px 9px;margin:4px;background:#294152;color:#e8e4cf;border:1px solid #7e7656;border-radius:4px;cursor:pointer;';return node;};
 function clearOverlay(){if(!overlayMap)return;for(const side of ['before','after']){const id='edit-history-'+side;for(const suffix of ['-fill','-line','-point'])if(overlayMap.getLayer(id+suffix))overlayMap.removeLayer(id+suffix);if(overlayMap.getSource(id))overlayMap.removeSource(id);}overlayMap=null;}
 function close(){request++;detailRequest++;clearOverlay();if(panel)host.releaseAppPanel?.(panel);panel?.remove();panel=null;}
 async function api(path,options){const token=settings.getToken?.()||host.localStorage.getItem('token')||host.sessionStorage.getItem('token');const response=await host.fetch('/api/edit-history/'+path,{...options,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...options?.headers}});const payload=await response.json();if(!response.ok)throw new Error(payload.message||'수정 이력을 불러오지 못했습니다.');return payload;}
 function compare(changes){
  clearOverlay();const map=settings.getMap?.();if(!map?.isStyleLoaded?.())throw new Error('기본 지도가 준비된 뒤 다시 비교하세요.');overlayMap=map;const all=[];
  ['before','after'].forEach((side,index)=>{const id='edit-history-'+side,color=index?'#ffbd59':'#5be0ff',items=changes.flatMap(change=>features(geometryOf(change[side]),{name:change.title}));all.push(...items);map.addSource(id,{type:'geojson',data:{type:'FeatureCollection',features:items}});map.addLayer({id:id+'-fill',source:id,type:'fill',filter:['==','$type','Polygon'],paint:{'fill-color':color,'fill-opacity':.12}});map.addLayer({id:id+'-line',source:id,type:'line',paint:{'line-color':color,'line-width':index?3:5,'line-opacity':.9,...(!index?{'line-dasharray':[2,1]}:{})}});map.addLayer({id:id+'-point',source:id,type:'circle',filter:['==','$type','Point'],paint:{'circle-color':color,'circle-radius':6}});});
  const points=[];const walk=value=>{if(!Array.isArray(value))return;if(typeof value[0]==='number'&&typeof value[1]==='number'&&value.slice(0,2).every(Number.isFinite))points.push(value);else value.forEach(walk);};all.forEach(f=>walk(f.geometry.coordinates));if(points.length){const bounds=points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]);map.fitBounds([[bounds[0],bounds[1]],[bounds[2],bounds[3]]],{padding:{top:90,bottom:90,left:60,right:Math.min(650,host.innerWidth*.45)},maxZoom:12,duration:500});}
 }
 function readable(value,field){if(value===undefined)return '(없음)';if(value===null)return '(미지정)';if(['geometry','geojson'].includes(field)){let count=0;const walk=v=>{if(Array.isArray(v)){if(typeof v[0]==='number')count++;else v.forEach(walk);}else if(v&&typeof v==='object')Object.values(v).forEach(walk);};walk(value);return (value.type||'도형')+' · 좌표 '+count.toLocaleString()+'개';}if(field==='desc'){const template=document.createElement('template');template.innerHTML=String(value);return template.content.textContent.trim().slice(0,4000)+'\n[이미지 '+template.content.querySelectorAll('img').length+'개]';}return (typeof value==='object'?JSON.stringify(value,null,2):String(value)).slice(0,5000);}
 async function open(kind,id){
  close();const generation=++request;
  panel=el('section');panel.id='map-edit-history-panel';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','수정 이력');panel.style.cssText='position:fixed;right:12px;top:70px;width:610px;max-width:94vw;max-height:85vh;overflow:auto;z-index:12000;padding:16px;border:1px solid #b29b59;border-radius:8px;background:#192a37;color:#dce7ec;box-shadow:0 8px 40px #0009;font:13px/1.6 system-ui;';
  panel.append(el('strong','🕘 수정 이력'),button('닫기',close));const status=el('p','이력을 불러오는 중…');status.setAttribute('role','status');panel.append(status);const list=el('div'),detailBox=el('div');panel.append(list,detailBox);document.body.appendChild(panel);host.bringAppPanelToFront?.(panel,{keepTimeControls:false});panel.addEventListener('pointerdown',()=>host.bringAppPanelToFront?.(panel,{keepTimeControls:false}));
  let offset=0;
  async function choose(row){const sequence=++detailRequest;clearOverlay();detailBox.replaceChildren();status.textContent='변경 전후 내용을 불러오는 중…';try{
   const detail=await api(kind+'/'+id+'/'+row._id);if(generation!==request||sequence!==detailRequest)return;
   status.textContent=detail.changes.length>1?'함께 수정한 '+detail.changes.length+'개 대상을 한 번에 복원합니다.':'변경 전후를 확인한 뒤 복원할 상태를 선택하세요.';
   detailBox.append(el('h3',row.title+' · v'+row.revisionBefore+' → v'+row.revisionAfter));
   if(detail.changes.some(change=>geometryOf(change.before)||geometryOf(change.after)))detailBox.append(button('지도에서 비교 · 이전: 하늘색 / 이후: 주황색',()=>{try{compare(detail.changes);}catch(error){status.textContent=error.message;}}));
   const table=el('table');table.style.cssText='width:100%;table-layout:fixed;border-collapse:collapse;';const header=el('tr');['항목','변경 전','변경 후'].forEach(text=>header.append(el('th',text)));table.append(header);
   for(const change of detail.changes){if(detail.changes.length>1){const tr=el('tr'),td=el('td',change.title);td.colSpan=3;tr.append(td);table.append(tr);}for(const field of change.fields){const tr=el('tr');[labels[field]||field,readable(change.before[field],field),readable(change.after[field],field)].forEach(text=>{const td=el('td',text);td.style.cssText='padding:7px;border:1px solid #465763;white-space:pre-wrap;overflow-wrap:anywhere;vertical-align:top;max-height:220px;';tr.append(td);});table.append(tr);}}detailBox.append(table);
   const canRestore=['admin','superuser'].includes(settings.getUser?.()?.role);
   for(const side of ['before','after']){const restore=button(side==='before'?'변경 전 상태로 복원':'변경 후 상태로 복원',async()=>{
    if(!host.confirm((detail.changes.length>1?detail.changes.length+'개 대상을 함께 ':'선택한 대상을 ')+(side==='before'?'변경 전':'변경 후')+' 상태로 복원할까요? 현재 편집 내용은 임시본으로 보관합니다.'))return;
    const buttons=detailBox.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);status.textContent='버전을 확인하고 복원하는 중…';
    try{const result=await api(kind+'/'+id+'/'+row._id+'/restore',{method:'POST',body:JSON.stringify({side,expected:detail.current})});if(generation!==request)return;for(const item of result.documents)client.track(item.kind,item.document);clearOverlay();status.textContent=result.message;try{await settings.onRestored?.(result);}catch(_){status.textContent='서버 복원 완료 · 편집창을 다시 열어 최신 내용을 확인하세요.';}host.dispatchEvent(new CustomEvent('map-edit-restored',{detail:result}));host.bringAppPanelToFront?.(panel,{keepTimeControls:false});await load(true);}catch(error){status.textContent=error.message;}finally{buttons.forEach(b=>b.disabled=false);}
   });restore.disabled=!canRestore;detailBox.append(restore);}if(!canRestore)detailBox.append(el('p','이전 버전 복원은 관리자만 할 수 있습니다.'));
  }catch(error){if(generation===request&&sequence===detailRequest)status.textContent=error.message;}}
  const more=button('다음 이력',()=>load(false));panel.append(more);
  async function load(reset){try{if(reset){offset=0;list.replaceChildren();detailBox.replaceChildren();detailRequest++;}const data=await api(kind+'/'+id+'?offset='+offset+'&limit=20');if(generation!==request)return;status.textContent=data.items.length?'현재 v'+data.currentRevision+' · 기록을 선택하면 변경 전후를 비교할 수 있습니다.':'기록된 수정 이력이 없습니다. 이 기능 적용 후 저장한 수정부터 기록됩니다.';for(const row of data.items){const entry=button(new Date(row.createdAt).toLocaleString('ko-KR')+' · '+(row.actor?.name||'이름 없음')+' · v'+row.revisionBefore+' → v'+row.revisionAfter+(row.action==='restore'?' · 복원':''),()=>choose(row));entry.style.display='block';entry.style.width='100%';entry.style.textAlign='left';list.append(entry);}offset+=data.items.length;more.hidden=data.items.length<20;more.style.display=data.items.length<20?'none':'inline-block';}catch(error){if(generation===request)status.textContent=error.message;}}
  await load(true);
 }
 function attach(kind,record,container){if(!record?._id||!container)return;client.track(kind,record,true);container.querySelector('.map-edit-history-button')?.remove();const node=button('🕘 수정 이력',event=>{event.stopPropagation();open(kind,String(record._id?.$oid||record._id));});node.className='map-edit-history-button';container.prepend(node);}
 return {...client,configure:options=>{settings=options;},attach,open,close,clearOverlay};
}
return {createVersionClient,geometryOf,features,install};
});
if(typeof window!=='undefined'&&window.MapEditHistory)window.MapEditHistory=window.MapEditHistory.install(window);
