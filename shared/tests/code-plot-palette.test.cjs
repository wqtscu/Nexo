'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
const {execute}=require('../../app/figures/code-plot.cjs');
const paths=require('../../app/runtime/platform.cjs').resolveRuntimePaths({projectRoot:root});
test('fresh code plots accept automatic native palettes and preserve explicit colors',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'palette-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 for(const [i,colors] of [null,[],['#123456']].entries())await t.test(JSON.stringify(colors),async()=>{
  const out=path.join(dir,'out-'+i);
  const code='fig,ax=plt.subplots()\nline,=ax.plot([0,1],[0,1])\nassert line.get_color()=='+JSON.stringify(colors?.length?colors[0]:'#7584FF')+'\n';
  await execute({paths,job:path.join(dir,'job-'+i),out,inputs:[],style:{palette_colors:colors},code});
  assert((await fs.stat(path.join(out,'figure.png'))).size>1000);
 });
});
