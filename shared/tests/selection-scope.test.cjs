'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const wb=require('../../app/figures/workbench.cjs'),{root,build}=require('./test-paths.cjs');
const service=require('../../app/models/services.cjs');let args,calls=0;service.callDeepSeek=async()=>{const call=Array.isArray(args)?args.shift():args;if(!Array.isArray(args))args=null;return {choices:[{finish_reason:call?'tool_calls':'stop',message:call?{tool_calls:[{id:'scope'+(++calls),type:'function',function:{name:'edit_selection',arguments:JSON.stringify(call)}}]}:{content:'Done'}}]}};
const {createStudio}=require('../studio-core.cjs');
test('point subsets reject outside indices and conflicting batches without altering state',()=>{
 const s={artifact:{id:'v'},config:{style:{point_styles:[]}},selection:{kind:'region',artifactId:'v',targets:[{id:'points:A',kind:'points',series:'A',point_indices:[2,3,7]}]}};
 const before=structuredClone(s);const edits=[{targetIds:['points:A'],pointIndices:[2],changes:{marker:'s'}},{targetIds:['points:A'],pointIndices:[7],changes:{marker:'*'}}];
 const p=wb.selectedEdits(s,{edits});assert.deepEqual(p.style.point_styles.map(o=>o.point_indices),[[2],[7]]);assert.deepEqual(s,before);
 assert.deepEqual(wb.selectedEdits(s,{targetIds:['points:A'],edits:edits.map(({targetIds,...o})=>o)}),p);
 for(const pointIndices of [[1],[2,2],[],[2.5]])assert.throws(()=>wb.selectedEdits(s,{targetIds:['points:A'],pointIndices,changes:{color:'#ff0000'}}),/圈选内/);
 assert.throws(()=>wb.selectedEdits(s,{edits:edits.map(({pointIndices,...o})=>o)}),/冲突/);assert.deepEqual(s,before);
 assert.throws(()=>wb.selectedEdits(s,{edits:[edits[0],{...edits[1],pointIndices:[2]}]}),/冲突/);
});
test('live rendering preserves coupled legend and marker artists during a local line edit',async()=>{
 const dataRoot=path.join(build,'selection-scope-qa');await fs.rm(dataRoot,{force:true,recursive:true});const studio=createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});await studio.initialize();const h=studio.handlers;
 try{let s=await h.createSession();s=await h.researchExample({id:s.id,preset:'scatter'});s=await h.renameSession({id:s.id,title:'Selection scope QA'});s=await h.editConfig({id:s.id,patch:{plot_type:'line',style:{line_style:'-',marker:'o'}}});await h.settingsSave({apiKey:'isolated-mock',model:'deepseek-flash'});
 const scene=await h.workbenchState({id:s.id}),data=await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),before=s.artifact.versionNumber;
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'curve:setosa'});args={changes:{color:'#7b2cbf',line_pt:2,line_style:'dashdot',alpha:.65}};s=await h.chat({id:s.id,text:'Only the selected line, preserve markers and legend'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);assert.equal(s.artifact.versionNumber,before+1);assert.equal(s.config.style.series_styles.setosa.line_style,'-.');
 const after=await h.workbenchState({id:s.id});for(const o of scene.objects.filter(o=>o.kind==='point'||o.component?.startsWith('legend_')))assert.deepEqual(after.objects.find(n=>n.id===o.id).current_style,o.current_style,o.id);
 for(const o of scene.objects.filter(o=>o.id!=='curve:setosa'&&o.kind!=='point'))assert.deepEqual(after.objects.find(n=>n.id===o.id),o,o.id);
 assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),data);const svg=await fs.readFile(s.artifact.svg,'utf8');assert(svg.includes('series_markers_0'));assert(svg.includes('stroke-dasharray'));assert(svg.includes('stroke-opacity: 0.65'));
 // A later selected point edit still replaces the independently rendered marker.
 await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'point:setosa:3'});args={changes:{marker:'*',color:'#ff0000'}};s=await h.chat({id:s.id,text:'Only this point'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);const next=await h.workbenchState({id:s.id});assert.equal(next.objects.find(o=>o.id==='point:setosa:3').current_style.marker,'*');for(const o of after.objects.filter(o=>o.kind==='point'&&o.id!=='point:setosa:3'))assert.deepEqual(next.objects.find(n=>n.id===o.id).current_style,o.current_style);assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),data);
 const id=s.artifact.id;await h.selectObject({id:s.id,artifactId:id,region:[0,0,1,1]});args=[{edits:[{targetIds:['points:setosa'],changes:{marker:'s'}},{targetIds:['points:setosa'],changes:{marker:'*'}}]},{targetIds:['points:setosa'],pointIndices:[2],changes:{color:'#00ff00'}}];s=await h.chat({id:s.id,text:'Two different selected points'});assert.equal(s.artifact.id,id,'Failed batch must not degrade to a partial commit');assert(s.messages.some(m=>m.text?.includes('完整 edits')));
 }finally{studio.close()}
});
