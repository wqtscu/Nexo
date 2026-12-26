'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {presentation}=require('../../app/figures/plot-presentation.cjs');
test('rendered legend position is based on screen geometry, with visibility independent of position',()=>{
 const scene={objects:[{id:'axes:0',kind:'axes',bounds:[.2,.2,.6,.6]},{id:'legend:0',kind:'legend',bounds:[.3,.1,.4,.05]}]};
 assert.equal(presentation(scene).legends[0].placement,'above');
 scene.objects[1].bounds=[.3,.85,.4,.05];assert.equal(presentation(scene).legends[0].placement,'below');
 scene.objects[1].bounds=[.3,-.05,.4,.1];assert.equal(presentation(scene).legends[0].fully_visible,false);
 scene.objects[1].bounds=[.3,.3,.4,.1];assert.equal(presentation(scene).legends[0].placement,'inside');
 assert.deepEqual(presentation({}).legends,[]);
});
