'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build,output}=require('./test-paths.cjs'),scopes=require('../../app/figures/selection-scope.cjs'),region=require('../../app/figures/region-selection.cjs'),wb=require('../../app/figures/workbench.cjs');
let next;const service=require('../../app/models/services.cjs');service.callDeepSeek=async()=>{const a=next;next=null;return {choices:[{finish_reason:a?'tool_calls':'stop',message:a?{tool_calls:[{id:'scope',type:'function',function:{name:'edit_selection',arguments:JSON.stringify(a)}}]}:{content:'Done'}}]}};
const {createStudio}=require('../studio-core.cjs');
test('dataset expansion uses exact provenance and excludes fitted curves; local restoration is lossless',()=>{
 const objects=[['A','one',false],['B','one',false],['C','two',false],['A fit','one',true]].map(([series,source_dataset_id,derived])=>({id:'curve:'+series,kind:'curve',series,source_dataset_id,derived,connected:true,point_count:1000}));
 const local={kind:'point',series:'A',index:2,artifactId:'v'};const x=scopes.apply({objects},local,'dataset_points');assert.deepEqual(x.targets.map(o=>o.series),['A','B']);assert(x.targets.every(o=>o.all&&!o.point_indices));assert.deepEqual(scopes.apply({objects},x,'local'),scopes.decorate({objects},local));assert.throws(()=>scopes.apply({objects},{kind:'xlabel'},'dataset_points'));
 const line=scopes.apply({objects},local,'series_lines');assert.equal(line.targets.length,1);assert.equal(line.targets[0].series,'A');
});
test('local segments, series points, dataset points and entire curve preserve all other objects and source bytes',async()=>{
 const dataRoot=path.join(build,'selection-levels-qa');await fs.rm(dataRoot,{recursive:true,force:true});const studio=createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});await studio.initialize();const h=studio.handlers;
 try{let s=await h.createSession();s=await h.researchExample({id:s.id,preset:'scatter'});s=await h.renameSession({id:s.id,title:'Selection levels QA'});s=await h.editConfig({id:s.id,patch:{plot_type:'line',style:{line_style:'-',marker:'o'}}});await h.settingsSave({apiKey:'isolated-mock-only',model:'deepseek-flash'});
 const data=await fs.readFile(path.join(s.artifact.out,'plot_data.csv'));let scene=await h.workbenchState({id:s.id});const initial=structuredClone(scene);
 const points=scene.objects.filter(o=>o.series==='setosa'&&o.kind==='point');const a=points[4],b=points[5],cx=(a.position[0]+b.position[0])/2,cy=(a.position[1]+b.position[1])/2;
 let r=await h.selectObject({id:s.id,artifactId:s.artifact.id,region:[cx-.015,cy-.015,.03,.03],selectionOnly:true});assert(r.selection.targets.some(t=>t.kind==='segments'));
 r=await h.selectObject({id:s.id,artifactId:s.artifact.id,scope:'segments',selectionOnly:true});const chosen=r.selection.targets.find(t=>t.series==='setosa');assert(chosen);assert(chosen.segment_indices.length<49);
 next={targetIds:[chosen.id],changes:{color:'#ff0000',line_pt:2,line_style:'--'}};s=await h.chat({id:s.id,text:'选中的局部线段改为红色虚线 2pt，点和图例不变'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);assert.deepEqual(s.config.style.segment_styles[0].segment_indices,chosen.segment_indices);let svg=await fs.readFile(s.artifact.svg,'utf8');assert(svg.includes('segment_style_0_'));assert(svg.includes('stroke: #ff0000'));scene=await h.workbenchState({id:s.id});for(const o of initial.objects)assert.deepEqual(scene.objects.find(x=>x.id===o.id),o,o.id);assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),data);
 // All points of one series remain compact and do not change line or legend.
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'point:setosa:2'});next={scope:'series_points',changes:{marker:'*',color:'#993399',marker_pt:7}};s=await h.chat({id:s.id,text:'这个点所在系列的全部点改为紫色五角星，大小7，其余不变'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);assert(s.config.style.point_styles.some(p=>p.all&&p.series==='setosa'));scene=await h.workbenchState({id:s.id});for(const o of scene.objects.filter(x=>x.kind==='point')){if(o.series==='setosa'){assert.equal(o.current_style.marker,'*');assert.equal(o.current_style.color,'#993399')}else assert.deepEqual(o,initial.objects.find(x=>x.id===o.id));}for(const o of initial.objects.filter(x=>x.component?.startsWith('legend_')))assert.deepEqual(scene.objects.find(x=>x.id===o.id),o);
 svg=await fs.readFile(s.artifact.svg,'utf8');assert(svg.includes('series_markers_0'));assert(!svg.includes('point_style_0_'));
 // Local point after an all-series edit remains independently editable.
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'point:setosa:2'});next={changes:{color:'#00aa00',marker:'s'}};s=await h.chat({id:s.id,text:'只把这一个点改成绿色方块'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);scene=await h.workbenchState({id:s.id});assert.equal(scene.objects.find(x=>x.id==='point:setosa:2').current_style.marker,'s');assert.equal(scene.objects.find(x=>x.id==='point:setosa:3').current_style.marker,'*');
 // Explicit dataset selection changes its three measured series, compactly.
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'point:setosa:2'});r=await h.selectObject({id:s.id,artifactId:s.artifact.id,scope:'dataset_points',selectionOnly:true});assert.equal(r.selection.targets.length,3);next={changes:{marker:'^',color:'#1155aa'}};s=await h.chat({id:s.id,text:'选中的数据点统一为蓝色三角形'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);scene=await h.workbenchState({id:s.id});for(const p of scene.objects.filter(x=>x.kind==='point'))assert.equal(p.current_style.marker,'^');assert.equal(s.config.style.segment_styles[0].color,'#ff0000');assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),data);
 // Whole-line change after segment styling updates that property throughout,
 // while preserving local width/opacity and all point appearances.
 const priorPoints=scene.objects.filter(x=>x.kind==='point');
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'curve:setosa'});next={changes:{color:'#442288',line_style:'-.'}};s=await h.chat({id:s.id,text:'整条曲线改为紫色点划线，点和图例不变'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);assert(s.config.style.segment_styles.every(x=>x.series!=='setosa'||(!x.color&&!x.line_style)));scene=await h.workbenchState({id:s.id});for(const p of priorPoints)assert.deepEqual(scene.objects.find(x=>x.id===p.id),p);assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),data);
 // Scope cannot be silently expanded by model for a local request.
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'point:setosa:2'});const before=s.artifact.id;next={scope:'dataset_points',changes:{color:'#000000'}};s=await h.chat({id:s.id,text:'只修改这一个点'});assert.equal(s.artifact.id,before);assert(s.messages.some(x=>x.text?.includes('扩大')));
 await fs.writeFile(path.join(output,'selection-levels.json'),JSON.stringify({passed:true,syntheticModel:true,realRenderer:true,cases:['local line segments preserve points legend axes','series point style compact','local point after whole series','dataset provenance expansion','model cannot silently expand','raw CSV unchanged'],artifact:s.artifact},null,2));
 }finally{studio.close()}
});

test('whole-group wording must express an edit, never merely preserve all other points',()=>{
 assert(!scopes.permitsExpansion('只改这一个点，其他所有点保持不变','dataset_points'));
 assert(!scopes.permitsExpansion('把同系列全部点变蓝色','dataset_points'));
 assert(scopes.permitsExpansion('把同一数据源的所有点变蓝色，图例不变','dataset_points'));
 assert(scopes.permitsExpansion('整条线变红色，点不变','series_lines'));
});
