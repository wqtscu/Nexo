const test=require('node:test'),assert=require('node:assert/strict');
test('ROI coordinates use original dimensions at different preview sizes and reverse drags',async()=>{
 const m=await import('../shared/roi-geometry.mjs');
 const a=m.pointerToPixel(110,70,{left:10,top:20,width:400,height:200},4000,2000);
 const b=m.pointerToPixel(210,120,{left:10,top:20,width:400,height:200},4000,2000);
 assert.deepEqual(a,[1000,500]);assert.deepEqual(m.rectangleFromPoints(b,a,4000,2000),[1000,500,2000,1000]);
 assert.deepEqual(m.pointerToPixel(60,45,{left:10,top:20,width:200,height:100},4000,2000),a);
 assert.deepEqual(m.pointerToPixel(-1,900,{left:10,top:20,width:400,height:200},4000,2000),[0,2000]);
 assert.equal(m.rectangleFromPoints(a,a,4000,2000),null);assert.equal(m.rectangleFromPoints([12.2,19.1],[12.2,19.1],4000,2000),null);assert.equal(m.pointerToPixel(0,0,{left:0,top:0,width:0,height:0},4000,2000),null);
});
test('ROI validation and line selection preserve exact pixel bounds',async()=>{
 const m=await import('../shared/roi-geometry.mjs');
 assert.deepEqual(m.parseCoordinates('0, 0, 480, 480',480,480),[0,0,480,480]);
 assert.throws(()=>m.parseCoordinates('0,0,481,480',480,480),/超出/);
 assert.throws(()=>m.parseCoordinates('300,0,20,480',480,480),/右下角/);
 assert.throws(()=>m.parseCoordinates('0,0,480,480',480,480,'line'),/超出/);
 assert.deepEqual(m.lineFromPoints([480,480],[0,0],480,480),[479,479,0,0]);
});
test('image action prompts carry dataset and explicit selection without invented calibration',async()=>{
 const m=await import('../shared/roi-geometry.mjs');const dataset={id:'raw-source',title:'STEM.tif'};
 const p=m.selectionPrompt(dataset,'zoom',[10,20,110,120],null);
 assert.equal(p.datasetId,'raw-source');assert.equal(p.submit,false);assert.match(p.text,/10, 20, 110, 120/);assert.match(p.text,/完整原图/);
 assert.throws(()=>m.selectionPrompt(dataset,'crop',null,null),/框选/);
 assert.throws(()=>m.selectionPrompt(dataset,'profile',[0,0,20,20],null),/线段/);
 assert.match(m.selectionPrompt(dataset,'fft',null,null).text,/清除已有 ROI/);
 assert.match(m.selectionPrompt(dataset,'atoms',null,null).text,/不将颜色解释为元素/);
});
