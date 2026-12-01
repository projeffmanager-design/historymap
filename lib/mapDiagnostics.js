'use strict';
function createMapDiagnostics({collections,runtime={}}){let cached=null,until=0,pending=null;
 async function read(){if(cached&&Date.now()<until)return cached;if(pending)return pending;pending=(async()=>{const data={};for(const [kind,collection]of Object.entries({marker:collections.castle,territory:collections.territories,source:collections.sourceRecords,history:collections.history})){try{const rows=await collection.find({deleted:{$ne:true}},{projection:{updatedAt:1,updated_at:1,_editRevision:1}}).sort({updatedAt:-1}).limit(1).maxTimeMS(1500).toArray();data[kind]={updatedAt:rows[0]?.updatedAt||rows[0]?.updated_at||null,revision:rows[0]?._editRevision??null};}catch(_){data[kind]={available:false};}}cached={edition:'map-diagnostics-20261201-1',serverTime:new Date(),...runtime,data};until=Date.now()+30000;return cached;})();try{return await pending;}finally{pending=null;}}
 return{read};}
module.exports={createMapDiagnostics};
