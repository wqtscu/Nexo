'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
test('sandbox code exposes bounded alignment helper and preserves two axis exports',async()=>{
 const dataRoot=path.join(build,'sequence-alignment-'+Date.now());
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true,filePaths:[]}),openPath:async()=>{},openExternal:async()=>{throw Error('No external action')}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});const s=await h.createSession();
  const code='m = match_numeric_sequence([90, 8, 2, 7, 4, 20], [2.001, 6.999, 4.002], atol=.003)\nassert m["reference_indices"] == [2, 3, 4]\ntry:\n    match_numeric_sequence([1, 2, 1, 2, 1], [1, 2, 1], atol=0)\nexcept ValueError as e:\n    assert "Ambiguous" in str(e)\nelse:\n    raise AssertionError("Ambiguous sequence accepted")\nfig, ax = plt.subplots(figsize=(6,4))\nother = ax.twinx()\nax.plot([1,2,3],[2,7,4],color="#12ab34",marker="s",linestyle="None")\nother.plot([1,2,3],[20,70,40],color="#ab1234",linestyle="--")\nax.set(xlabel="Synthetic coordinate",ylabel="Synthetic amplitude",yscale="log")\nother.set_ylabel("Synthetic angle")\nfig.tight_layout()\n';
  const result=await h.runPlotCode({id:s.id,datasetIds:[],title:'Synthetic alignment contract',code});
  assert.equal(result.presentation.length,2);assert.equal(result.presentation[0].yscale,'log');assert.equal(result.presentation[1].yscale,'linear');assert.equal(result.presentation[0].series[0].color,'#12ab34ff');
  const out=result.session.artifact.out;const project=JSON.parse(await fs.readFile(path.join(out,'project.json')));
  assert(project.reproducibility.files['code/numeric_alignment.py']);
  for(const ext of ['png','svg','pdf','pptx'])assert((await fs.stat(path.join(out,'figure.'+ext))).size>0);
 }finally{await studio.close()}
});
