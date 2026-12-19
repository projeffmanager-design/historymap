'use strict';
const express=require('express'),jwt=require('jsonwebtoken'),vm=require('node:vm'),fs=require('node:fs');
const {createRoyalLineageRouter}=require('../../lib/royalLineage');
function appFixture(){
 const app=express(),secret='local-royal-lineage-test-key',state={document:null,failSave:false};
 app.use(express.json({limit:'256kb'}));
 const collection={async findOne(){return state.document&&structuredClone(state.document);},async updateOne(query,update,options){
  if(state.failSave)throw Error('test write failure');
  if(state.document&&state.document.revision!==query.revision){if(options.upsert)throw Object.assign(Error('duplicate'),{code:11000});return{matchedCount:0};}
  const inserting=!state.document;state.document={_id:query._id,...structuredClone(update.$set)};
  return inserting?{upsertedCount:1,upsertedId:query._id}:{matchedCount:1};
 }};
 const source=fs.readFileSync(require.resolve('../../server'),'utf8'),start=source.indexOf('const verifyAdmin ='),end=source.indexOf('const verifyApprover =',start);
 const context=vm.createContext({jwt,jwtSecret:secret,console:{log(){}}});vm.runInContext(source.slice(start,end),context);context.verifyAdmin=vm.runInContext('verifyAdmin',context);
 app.use('/api/royal-lineages/goryeo',createRoyalLineageRouter({collection,verifyAdmin:context.verifyAdmin}));
 const tokenFor=(role='admin')=>jwt.sign({role,userId:'test-admin',username:'계보 검증 관리자'},secret,{expiresIn:'1h'});
 return{app,state,collection,verifyAdmin:context.verifyAdmin,tokenFor};
}
module.exports={appFixture};
