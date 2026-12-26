'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {root,build,output}=require('./test-paths.cjs');
let commands=[],bodies=[];
require('../../app/models/services.cjs').callDeepSeek=async(auth,model,body)=>{
 bodies.push(body);if(body.messages[0]?.content.startsWith('Name a scientific'))return {choices:[{finish_reason:'stop',message:{content:'{"title":"General plotting verification"}'}}]};
 const c=commands.shift();assert(c,'unexpected model request');return {choices:[c.tool?{finish_reason:'tool_calls',message:{tool_calls:[{id:'code-'+bodies.length,type:'function',function:{name:c.tool,arguments:JSON.stringify(c.args)}}]}}:{finish_reason:'stop',message:{content:c.message}}]};
};
test('general code plots: isolation, repair, native conversion, versions and exports',async()=>{
 const dataRoot=path.join(build,'code-plot-qa-'+Date.now()),folder=path.join(root,'resources/research');
 // The app's legacy data directory can be a link to the active store.
 const realDataRoot=dataRoot+'-store';
 await fs.mkdir(realDataRoot);
 await fs.symlink(realDataRoot,dataRoot,'dir');
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});const imported=await h.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:[{path:'iris.csv'}]});assert(imported.complete);const d=imported.results[0].dataset;
  const forbidden=path.join(dataRoot,'outside-canary.txt');await fs.writeFile(forbidden,'do not read');process.env.TEST_CODE_SECRET='must-not-reach-child';
  const code=`import socket, subprocess, os\nfrom pathlib import Path\ndf = data[${JSON.stringify(d.id)}]\nfor target in [${JSON.stringify(forbidden)}, inputs[${JSON.stringify(d.id)}]['path']]:\n    try:\n        open(target, 'w').write('bad')\n    except PermissionError:\n        pass\n    else:\n        raise AssertionError('input write allowed')\ntry:\n    Path(${JSON.stringify(forbidden)}).read_text()\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError('outside read allowed')\ntry:\n    socket.socket().connect(('127.0.0.1',9))\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError('network allowed')\ntry:\n    subprocess.run(['/bin/echo','bad'],check=True)\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError('subprocess allowed')\nassert 'TEST_CODE_SECRET' not in os.environ\nfig = plt.figure(figsize=(9,4),layout='constrained')\nax = fig.add_subplot(121)\nax.scatter(df['sepal_length_cm'],df['petal_length_cm'],s=12)\nax.set(xlabel='Sepal length (cm)',ylabel='Petal length (cm)',title='Measured flowers')\ninset = ax.inset_axes([.1,.55,.3,.3])\ninset.hist(df['sepal_length_cm'],bins=8,color=palette[1])\nax3 = fig.add_subplot(122,projection='3d')\nax3.scatter(df['sepal_length_cm'],df['sepal_width_cm'],df['petal_length_cm'],s=8)\nax3.set(xlabel='Sepal length',ylabel='Sepal width',zlabel='Petal length')\nprint({'rows':len(df),'isolation':'passed'})\n`;
  await h.settingsSave({apiKey:'test-only-code',model:'deepseek-flash'});
  commands=[{tool:'run_plot_code',args:{datasetIds:[d.id],title:'General scientific figure',code:'fig = undefined_name'}},{tool:'run_plot_code',args:{datasetIds:[d.id],title:'General scientific figure',code}},{message:'Created measured scatter, inset histogram and 3D panel.'}];
  s=await h.chat({id:s.id,text:'Create a measured scatter with histogram inset and a 3D panel.'});assert.equal(s.agentRun.status,'completed_with_errors',s.messages.at(-1).text);assert.equal(s.agentRun.step,2);assert.equal(s.figures.length,1);assert.equal(s.config.plot_type,'custom');assert(bodies.some(b=>b.messages.some(m=>m.role==='tool'&&m.content.includes('NameError'))));
  assert.equal(await fs.readFile(forbidden,'utf8'),'do not read');let first=s.artifact;const figureId=s.activeFigureId;const script=await h.readPlotCode({id:s.id,figureId});assert.equal(script.code,code);assert.deepEqual(script.datasetIds,[d.id]);assert((await h.workbenchState({id:s.id})).code_editable);
  const revised=await h.runPlotCode({id:s.id,figureId,datasetIds:[d.id],title:'Revised general figure',code:code+'\nfig.axes[0].set_title("Edited without template")\n'});assert.equal(revised.version,2);s=revised.session;
  await assert.rejects(h.runPlotCode({id:s.id,figureId,datasetIds:[d.id],title:'Invalid',code:'raise RuntimeError("deliberate")'}),/deliberate/);assert.equal((await h.readPlotCode({id:s.id,figureId})).code.endsWith('template")\n'),true);
  s=await h.undoEdit({id:s.id,artifactId:s.artifact.id});assert.equal(s.artifact.id,first.id);
  commands=[{tool:'read_plot_code',args:{figureId}},{tool:'run_plot_code',args:{figureId,datasetIds:[d.id],title:'Second-turn edit',code:code+'\nfig.axes[0].set_title("Second conversation turn")\n'}},{message:'Updated the same figure.'}];
  s=await h.chat({id:s.id,text:'Change the title of this figure.'});assert.equal(s.agentRun.status,'completed',s.messages.at(-1).text);assert.equal(s.activeFigureId,figureId);
  s=await h.quickEdit({id:s.id,artifactId:s.artifact.id,key:'font_pt',value:11});assert.equal(s.config.plot_type,'custom');assert((await h.readPlotCode({id:s.id,figureId})).code.includes('set_fontsize(11)'));first=s.artifact;
  await h.setEditLocks({id:s.id,locks:{style:true}});await assert.rejects(h.runPlotCode({id:s.id,figureId,datasetIds:[d.id],title:'Locked',code}),/显式锁/);
  await assert.rejects(h.runPlotCode({id:s.id,datasetIds:['foreign'],title:'Out of scope',code}),/范围/);
  await h.setEditLocks({id:s.id,locks:{style:false}});
  const native=await h.plotBatch({id:s.id,plots:[{dataset_id:d.id,plot_type:'scatter',mapping:{x:'sepal_length_cm',y:['petal_length_cm']},figure_title:'Native source'}]});
  const nativeId=native.session.activeFigureId,nativeOut=native.session.artifact.out,rawBefore=await fs.readFile(path.join(nativeOut,'plot_data.csv'));
  const converted=await h.runPlotCode({id:s.id,figureId:nativeId,datasetIds:[d.id],title:'Native with custom inset',code:'fig = base_figure()\nax = fig.axes[0]\nsmall = ax.inset_axes([.12,.6,.28,.28])\ndf = data['+JSON.stringify(d.id)+']\nsmall.hist(df["sepal_width_cm"],bins=8)\n'});
  assert.equal(converted.version,2);assert.deepEqual(await fs.readFile(path.join(converted.session.artifact.out,'base/plot_data.csv')),rawBefore);
  const plan=await require('../../app/runtime/platform.cjs').workerLaunch({paths:require('../../app/runtime/platform.cjs').resolveRuntimePaths({projectRoot:root}),dataRoot});
  const exported=await require('../../app/runtime/worker-client.cjs').runWorker(plan,{action:'bundle',artifact:first.out,target:path.join(dataRoot,'export'),formats:['png','svg','pdf','pptx']});assert(exported.path);
  const pptx=await fs.readFile(path.join(first.out,'figure.pptx'));assert.equal(pptx.subarray(0,2).toString(),'PK');
  const stat=await fs.stat(path.join(first.out,'figure.png'));assert(stat.size>10000);
  await assert.rejects(require('../../app/figures/code-plot.cjs').execute({paths:require('../../app/runtime/platform.cjs').resolveRuntimePaths({projectRoot:root}),job:path.join(dataRoot,'timeout-job'),out:path.join(dataRoot,'timeout-output'),inputs:[],code:'while True: pass',timeoutMs:2500}),/超时/);
  await fs.mkdir(output,{recursive:true});await fs.copyFile(path.join(first.out,'figure.png'),path.join(output,'general-plot-preview.png'));await fs.copyFile(path.join(converted.session.artifact.out,'figure.png'),path.join(output,'native-custom-inset-preview.png'));
  await fs.writeFile(path.join(output,'general-plot-tests.json'),JSON.stringify({passed:true,model:'mocked; no network requests',actualPythonSandbox:true,repair:true,denied:['outside-read','input-write','network','subprocess'],secretAbsent:true,versionsUndo:true,explicitLocks:true,nativeConversion:true,formats:['png','svg','pdf','pptx'],out:first.out,native:converted.session.artifact.out},null,2));
 }finally{studio.close();delete process.env.TEST_CODE_SECRET}
});
