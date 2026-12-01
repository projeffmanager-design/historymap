'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {calculateSimplification}=require('../simplify_territory');
test('pure territory simplification preserves holes and leaves the original available for revision history',()=>{
 const original={type:'Polygon',coordinates:[[[0,0],[1,0],[2,0],[2,2],[0,2],[0,0]],[[.5,.5],[.5,1],[1,1],[1,.5],[.5,.5]]]};
 const before=JSON.parse(JSON.stringify(original)),result=calculateSimplification(original,10);
 assert.deepEqual(original,before);
 assert.equal(result.geometry.coordinates.length,2);
 for(const ring of result.geometry.coordinates){assert.ok(ring.length>=4);assert.deepEqual(ring[0],ring.at(-1));}
 assert.deepEqual(result.bbox,{minLat:0,maxLat:2,minLng:0,maxLng:2});
 assert.ok(result.afterVertices<result.beforeVertices);
});
