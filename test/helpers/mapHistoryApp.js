'use strict';
const express=require('express'),jwt=require('jsonwebtoken'),fs=require('node:fs'),vm=require('node:vm');
const {fixture,id}=require('./mapHistoryStore');
const {createMapEditHistory,expectedRevision,revision}=require('../../lib/mapEditHistory');
const {validateContributorUpdate}=require('../../lib/markerContributor');
function appFixture(){
 const store=fixture(),app=express();app.use(express.json({limit:'10mb'}));
 const marker=store.add('marker',1,{name:'수정 이력 검증 마커',desc:'변경 전 원문 설명',lat:34,lng:129,built_year:1,history:[{name:'수정 이력 검증 마커',country_id:String(id(9)),start_year:1,start_month:1,end_year:null,place_type:'normal'}],createdBy:'로컬 연구자'});
 store.add('drawing',2,{name:'검증 강',type:'river',start_year:1,color:'#3388ff',geojson:{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[[129,34],[129.1,34.1],[129.2,34]]}}});
 const secret='local-test-signing-key-not-a-production-secret',user={userId:String(id(99)),username:'이력 검증 편집자',role:'admin',isGuest:false};
 const source=fs.readFileSync(require.resolve('../../server'),'utf8'),slice=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 let service;
 const context=vm.createContext({app,jwt,jwtSecret:secret,collections:store.collections,toObjectId:value=>{try{return new (require('mongodb').ObjectId)(value);}catch(_){return null;}},getMongoClient:()=>store.client,
  createMapEditHistory:options=>(service=createMapEditHistory({...options,historyCollection:store.collection('map_edit_revisions')})),expectedRevision,editRevision:revision,setEditVersion:(res,doc)=>res.set('X-Edit-Revision',String(revision(doc))),validateContributorUpdate,
  _geometryHasSelfIntersection:()=>false,hasSameCastleDuplicateIdentity:()=>true,findDuplicateCastleCandidate:async()=>null,syncCastleHistoricalRelations:async()=>{},patchCastleInStaticFile(){},logCRUD(){},logActivity:async()=>{},
  _castleCache:null,_castleCacheTime:0,territoriesCache:null,territoriesCacheTime:null,naturalFeaturesCache:null,naturalFeaturesCacheTime:null,_dirtyTerritoryIds:new Set(),_territoryDirty:false,rebuildTerritoryTilesIncremental:async()=>{},
  console:{log(){},warn(){},error(){}}
 });
 vm.runInContext(slice('const verifyToken =','const getOptionalAuthUser ='),context);
 vm.runInContext(slice('const verifyAdmin =','const verifyApprover ='),context);
 vm.runInContext(slice("        app.put('/api/castle/:id',",'        // 지도에서 선택한 여러 성에'),context);
 vm.runInContext(slice("        app.put('/api/drawings/:id',",'        // DELETE: 그리기 정보 삭제'),context);
 vm.runInContext(slice('    // 지도 편집 이력은 원본 저장과','    isAppSetup = true;'),context);
 app.get('/api/castle/:id',async(req,res)=>{const row=store.data.castle.find(doc=>String(doc._id)===req.params.id);res.status(row?200:404).json(row||{message:'missing'});});
 const token=jwt.sign(user,secret,{expiresIn:'1h'});
 return {app,store,service,user,token,tokenFor:role=>jwt.sign({...user,role},secret,{expiresIn:'1h'}),marker,source,id};
}
module.exports={appFixture};
