'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build,output,measurementData}=require('./test-paths.cjs'),styles=require('../../app/figures/plot-skills.cjs');
let responses=[];
require('../../app/models/services.cjs').callDeepSeek=async()=>responses.length?({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'battery-'+responses.length,type:'function',function:{name:'plot_battery_files',arguments:responses.shift()}}]}}]}):({choices:[{finish_reason:'stop',message:{content:'8个文件各自前10圈已绘制为8个子图并组成大图，1个仅静置文件已排除。'}}]});
test('battery defaults contain appearance only and preserve explicit overrides and unrelated chart styles',()=>{
 const style=styles.defaults({}, {},'gcd');assert(style.show_top&&style.show_right);assert.equal(style.tick_direction,'in');assert.equal(style.axes_gradient.length,4);assert.equal(style.line_style,'-');assert.equal(new Set(style.palette_colors).size,style.palette_colors.length);assert(!('xlim' in style||'capacity_unit' in style));assert.deepEqual(styles.defaults({}, {},'scatter'),{});assert.equal(styles.defaults({plotPreferences:[{key:'font_pt',value:13}]},{},'gcd').font_pt,13);
});
test('compact per-file operation survives malformed JSON and renders ten measured cycles, with explicit rest-only exclusion',async t=>{
 const folder=measurementData,names=(await fs.readdir(folder).catch(()=>[])).filter(n=>/\.ndax$/i.test(n)).sort();if(!names.length){t.skip('private original measurements unavailable');return;}
 const dataRoot=await fs.mkdtemp(path.join(build,'battery-style-'));t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));await fs.mkdir(output,{recursive:true});const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});const imports=await h.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:names.map(path=>({path}))});assert(imports.complete);await h.agentMode({id:s.id,enabled:true});await h.settingsSave({apiKey:'test-only-battery-style',model:'deepseek-flash'});
  const args={datasetIds:imports.results.map(r=>r.dataset.id),firstCycles:10};responses=['{"datasetIds":[',JSON.stringify(args)];

  s=await h.chat({id:s.id,text:'每个文件单独绘制前10圈的充放电，然后组成一张大图；容量保留mAh。'});assert.equal(s.agentRun.status,'completed',s.messages.at(-1).text);assert.equal(s.agentRun.step,1);assert.equal(s.agentRun.protocolDiagnostics.length,1);assert.equal(s.figures.length,9);assert.equal(s.config.composition.panels.length,8);const composition=s.artifact; s=await h.selectVersion({id:s.id,artifactId:composition.id});assert.equal(s.config.plot_type,'composition');
  const panels=[];
  for(const f of s.figures.filter(f=>f.plotType==='gcd')){
   const view=await h.selectFigure({id:s.id,figureId:f.id}),project=JSON.parse(await fs.readFile(path.join(view.artifact.out,'project.json'),'utf8')),csv=await fs.readFile(path.join(view.artifact.out,'plot_data.csv'),'utf8');
   const expected=imports.results.find(r=>r.dataset.id===view.dataset.id).dataset.cycles.slice(0,10);assert.equal(project.inputs.length,1);assert.equal(project.series.length,expected.length*2);assert.deepEqual(view.config.cycles,expected);assert.equal(view.config.capacity_unit,'mAh');assert.equal(view.config.style.tick_direction,'in');assert(view.config.style.axes_gradient);assert.equal(view.config.style.line_style,'-');const svg=await fs.readFile(path.join(view.artifact.out,'figure.svg'),'utf8');assert(svg.includes('axes_gradient_127'));assert(!svg.includes('<image'));
   const scene=JSON.parse(await fs.readFile(path.join(view.artifact.out,'interaction.json'),'utf8'));const curves=scene.objects.filter(o=>o.kind==='curve');assert(curves.every(c=>c.current_style.line_style==='-'));panels.push({id:f.id,title:f.title,out:view.artifact.out,cycles:view.config.cycles,curves:curves.length});
   if(panels.length===1){const edited=await h.editConfig({id:s.id,patch:{style:{axes_gradient:null,line_style:'--',palette_colors:['#123456']}}});assert.equal(await fs.readFile(path.join(edited.artifact.out,'plot_data.csv'),'utf8'),csv);const editedAgain=await h.editConfig({id:s.id,patch:{style:{font_pt:12}}});assert.equal(editedAgain.config.style.axes_gradient,null);assert.equal(editedAgain.config.style.line_style,'--');}
  }
  await fs.writeFile(path.join(output,'battery-style-tests.json'),JSON.stringify({passed:true,model:'mocked tool calls with malformed first response',actualParserRenderer:true,panels,composition,protocolDiagnostics:s.agentRun.protocolDiagnostics,files:9,plotted:8,restOnly:1,shortFiles:panels.filter(p=>p.cycles.length<10),measurementInvariantAfterStyleEdit:true},null,2));await fs.copyFile(path.join(panels[0].out,'figure.png'),path.join(output,'battery-style-preview.png'));await fs.copyFile(path.join(composition.out,'figure.png'),path.join(output,'battery-ten-cycles-preview.png'));
 }finally{await studio.close();}
});
