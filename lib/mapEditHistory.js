'use strict';
const {ObjectId,BSON}=require('mongodb');
const FIELDS={
 marker:['name','lat','lng','desc','photo','video_url','history','country_id','built_year','built_month','destroyed_year','destroyed_month','start_year','end_year','is_capital','is_battle','is_gateway','is_military_flag','is_natural_feature','is_label','label_type','linked_country_id','linked_phase_id','label_color','label_size','natural_feature_type','custom_icon','icon_width','icon_height','general_name','general_photo','troop_count','troop_type','path_data','createdBy','createdByUserId','originContributionId','originContributor'],
 drawing:['name','type','geojson','color','line_width','path_label','path_label_size','hide_path_line','start_year','end_year','territory_boundaries'],
 natural:['name','name_en','type','geometry','color','start_year','end_year','desc','photo','territory_boundaries'],
 territory:['name','name_ko','name_en','level','country_id','parent_id','start_year','end_year','geometry','bbox','boundary_preserve','hidden','river_boundaries']
};
const COLLECTIONS={marker:'castle',drawing:'drawings',natural:'naturalFeatures',territory:'territories'};
const fail=(status,message,code)=>{throw Object.assign(new Error(message),{status,code});};
const copy=value=>BSON.EJSON.parse(BSON.EJSON.stringify(value));
const revision=doc=>Number.isSafeInteger(doc?._editRevision)?doc._editRevision:0;
const canonical=value=>value===undefined?'undefined':'json:'+JSON.stringify(BSON.EJSON.serialize(value,{relaxed:false}),(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const snapshot=(kind,doc)=>Object.fromEntries(FIELDS[kind].filter(key=>Object.prototype.hasOwnProperty.call(doc,key)).map(key=>[key,copy(doc[key])]));
const changedFields=(before,after)=>[...new Set([...Object.keys(before||{}),...Object.keys(after||{})])].filter(key=>canonical(before?.[key])!==canonical(after?.[key]));
function expectedRevision(req){
 const raw=req.headers?.['if-match']??req.body?._expectedRevision??req.body?._editRevision;
 if(raw===undefined)return undefined;
 const text=String(raw).replace(/^"|"$/g,'').replace(/^v/,'');
 if(!/^\d+$/.test(text)||!Number.isSafeInteger(Number(text)))fail(400,'편집 버전이 올바르지 않습니다.','EDIT_VERSION_INVALID');
 return Number(text);
}
function createMapEditHistory({collections,getMongoClient,historyCollection,validateGeometry=()=>{}}){
 const history=()=>historyCollection||collections.castle.s.db.collection('map_edit_revisions');
 let indexes;
 async function ready(){if(!indexes)indexes=history().createIndex({kind:1,objectId:1,createdAt:-1});await indexes;}
 function target(kind,id){if(!Object.prototype.hasOwnProperty.call(FIELDS,kind))fail(400,'지원하지 않는 편집 대상입니다.');if(!ObjectId.isValid(id))fail(400,'대상 ID가 올바르지 않습니다.');return {kind,id:String(new ObjectId(id)),_id:new ObjectId(id),collection:collections[COLLECTIONS[kind]]};}
 const filter=(doc)=>({_id:doc._id,...(revision(doc)===0?{$or:[{_editRevision:0},{_editRevision:{$exists:false}}]}:{_editRevision:revision(doc)})});
 function checkExpected(current,expected){
  if(expected===undefined){if(revision(current)>0)fail(428,'편집 버전이 없습니다. 편집창을 다시 열고 저장해 주세요.','EDIT_VERSION_REQUIRED');return;}
  if(!Number.isSafeInteger(expected)||expected<0)fail(400,'편집 버전이 올바르지 않습니다.');
  if(revision(current)!==expected)fail(409,'다른 창이나 사용자가 먼저 수정했습니다. 현재 편집은 유지됩니다. 최신 내용을 다시 열어 비교해 주세요.','EDIT_CONFLICT');
 }
 function cleanUpdate(update){
  const result={$set:{},$unset:{}};
  for(const op of Object.keys(update||{})){if(!['$set','$unset'].includes(op))fail(400,'지원하지 않는 변경 방식입니다.');
   for(const [key,value]of Object.entries(update[op]||{})){
    if(key==='_id'||key.startsWith('_edit')||key==='_expectedRevision'||key==='updatedAt')continue;
    if(key.startsWith('$')||key.includes('.')||['__proto__','constructor','prototype'].includes(key))fail(400,'변경 필드가 올바르지 않습니다.');
    result[op][key]=value;
   }
  }
  return result;
 }
 async function applyInSession(changes,user,{session,action='update',restoredFrom=null}={}){
  if(!Array.isArray(changes)||!changes.length||changes.length>500)fail(400,'변경 대상은 1~500개여야 합니다.');
  const targets=changes.map(change=>({...target(change.kind,change.id),change})),keys=new Set(targets.map(t=>t.kind+':'+t.id));
  if(keys.size!==targets.length)fail(400,'변경 대상 ID가 중복되었습니다.');
  const groups=new Map();for(const t of targets){if(!groups.has(t.kind))groups.set(t.kind,[]);groups.get(t.kind).push(t);}
  const plans=[],batchId=new ObjectId(),at=new Date();
  for(const group of groups.values()){
   const documents=await group[0].collection.find({_id:{$in:group.map(t=>t._id)}},{session}).toArray(),byId=new Map(documents.map(doc=>[String(doc._id),doc]));
   for(const t of group){const before=byId.get(t.id);if(!before||before.deleted===true)fail(404,'편집 대상을 찾을 수 없습니다.');checkExpected(before,t.change.expected);
    const patch=cleanUpdate(t.change.update),after={...before,...copy(patch.$set),_editRevision:revision(before)+1,updatedAt:at};for(const key of Object.keys(patch.$unset))delete after[key];
    validateGeometry(t.kind,after,before);
    const beforeState=snapshot(t.kind,before),afterState=snapshot(t.kind,after);
    if(BSON.calculateObjectSize({before:beforeState,after:afterState})>14*1024*1024)fail(413,'변경 이력이 너무 큽니다. 설명의 이미지를 파일로 업로드한 뒤 다시 저장하세요.');
    plans.push({...t,before,after,patch,row:{_id:new ObjectId(),batchId,kind:t.kind,objectId:t.id,title:after.name_ko||after.name||t.id,revisionBefore:revision(before),revisionAfter:revision(after),before:beforeState,after:afterState,fields:changedFields(beforeState,afterState),actor:{id:String(user?.userId||''),name:String(user?.username||'')},createdAt:at,action,restoredFrom}});
   }
  }
  for(const group of groups.values()){
   const entries=plans.filter(p=>p.kind===group[0].kind),ops=entries.map(p=>{const update={$set:{...p.patch.$set,updatedAt:at},$inc:{_editRevision:1}};if(Object.keys(p.patch.$unset).length)update.$unset=p.patch.$unset;return {updateOne:{filter:filter(p.before),update}};});
   const result=ops.length===1?await group[0].collection.updateOne(ops[0].updateOne.filter,ops[0].updateOne.update,{session}):await group[0].collection.bulkWrite(ops,{ordered:true,session});
   if(result.matchedCount!==entries.length)fail(409,'저장 중 다른 수정이 발생했습니다. 최신 내용을 확인하세요.','EDIT_CONFLICT');
  }
  await history().insertMany(plans.map(p=>p.row),{session});
  return {batchId:String(batchId),documents:plans.map(p=>({kind:p.kind,id:p.id,document:p.after})),revisions:plans.map(p=>({kind:p.kind,id:p.id,revision:revision(p.after)}))};
 }
 async function transaction(work){await ready();const session=getMongoClient().startSession();try{return await session.withTransaction(()=>work(session));}finally{await session.endSession();}}
 async function update(changes,user,afterSave){
  return transaction(async session=>{
   const result=await applyInSession(changes,user,{session});
   if(afterSave)await afterSave(result,session);
   return result;
  });
 }
 async function list(kind,id,{offset=0,limit=20}={}){
  target(kind,id);const rows=await history().find({kind,objectId:String(id)},{projection:{before:0,after:0}}).sort({createdAt:-1,_id:-1}).skip(Math.min(10000,Math.max(0,Number(offset)||0))).limit(Math.min(50,Math.max(1,Number(limit)||20))).toArray();
  const current=await collections[COLLECTIONS[kind]].findOne({_id:new ObjectId(id)},{projection:{_editRevision:1,name:1,name_ko:1,deleted:1}});if(!current||current.deleted)fail(404,'편집 대상을 찾을 수 없습니다.');
  return {items:rows,currentRevision:revision(current),title:current.name_ko||current.name||id};
 }
 async function detail(kind,id,historyId,{session}={}){
  target(kind,id);if(!ObjectId.isValid(historyId))fail(400,'이력 ID가 올바르지 않습니다.');
  const selected=await history().findOne({_id:new ObjectId(historyId),kind,objectId:String(id)},{session});if(!selected)fail(404,'수정 이력을 찾을 수 없습니다.');
  const rows=await history().find({batchId:selected.batchId},{session}).toArray();
  const current=[];for(const row of rows){const t=target(row.kind,row.objectId),doc=await t.collection.findOne({_id:t._id},{session});if(!doc||doc.deleted)fail(409,'함께 수정된 대상이 삭제되어 복원할 수 없습니다.');current.push({kind:row.kind,id:row.objectId,revision:revision(doc),title:doc.name_ko||doc.name||row.objectId});}
  return {selected,changes:rows,current};
 }
 async function restore(kind,id,historyId,body,user){
  if(!['admin','superuser'].includes(user?.role))fail(403,'이전 버전 복원은 관리자만 할 수 있습니다.');
  if(!['before','after'].includes(body?.side))fail(400,'복원할 상태를 선택하세요.');
  return transaction(async session=>{
   const data=await detail(kind,id,historyId,{session}),versions=Array.isArray(body.expected)?body.expected:[];
   if(versions.some(v=>!Number.isSafeInteger(v.revision)||v.revision<0))fail(400,'복원 대상 버전이 올바르지 않습니다.');
   if(versions.length!==data.current.length||new Set(versions.map(v=>v.kind+':'+v.id)).size!==versions.length)fail(409,'함께 복원할 모든 대상의 최신 버전을 확인해 주세요.','EDIT_CONFLICT');
   const changes=data.changes.map(row=>{const version=versions.find(v=>v.kind===row.kind&&v.id===row.objectId);if(!version)fail(409,'복원 대상 버전이 빠졌습니다.');
    const state=row[body.side],unset=Object.fromEntries(FIELDS[row.kind].filter(key=>!Object.prototype.hasOwnProperty.call(state,key)).map(key=>[key,'']));
    return {kind:row.kind,id:row.objectId,expected:version.revision,update:{$set:state,$unset:unset}};
   });
   return applyInSession(changes,user,{session,action:'restore',restoredFrom:{historyId:String(historyId),side:body.side}});
  });
 }
 return {update,list,detail,restore};
}
module.exports={createMapEditHistory,expectedRevision,revision,changedFields,FIELDS};
