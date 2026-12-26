'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'../..'),version=require('../../package.json').version,dataRoot=path.join(root,'build/v'+version+'/reference-application-'+Date.now());
const platform=require('../../app/runtime/platform.cjs'),paths=platform.resolveRuntimePaths({projectRoot:root}),figures=require('../../app/figures/figures.cjs'),lifecycle=require('../../app/workspace/session-lifecycle.cjs');
const {create,verified,appearancePatch}=require('../../app/figures/reference-style-application.cjs'),reference=require('../../app/figures/reference-style.cjs');
const style={palette_colors:['#AA3344','#4488AA','#BBBB44'],font_pt:10,line_pt:1.4,tick_direction:'in',axes_background:'#F0F4FA',legend_frame:false};
const provenance={schema:1,kind:'reference-appearance',referenceSha256:'f'.repeat(64),model:'test-only-mocked',source:'Synthetic test',styleDefaults:style,scientificDataTransferred:false};
const signal=()=>new AbortController().signal;
let plan;async function engine(req,s){plan??=await platform.workerLaunch({paths,dataRoot});return require('../../app/runtime/worker-client.cjs').runWorker(plan,req,s)}
function session(){const s={id:randomUUID(),title:'Reference style test',config:lifecycle.initialConfig(),template:'nature_compact',messages:[],versions:[],datasetId:'iris',artifact:null,datasetEntries:[{id:'iris'}],editLocks:{},agentPermission:'workspace'};figures.ensure(s);return s;}
async function native(s,preset='scatter'){
 const def=require('../../resources/research/presets.json').find(p=>p.id===preset),out=path.join(dataRoot,'projects',s.id,randomUUID()),file=path.join(root,'resources/research/iris.csv'),metadata=path.join(root,'resources/research/iris.metadata.json');
 const result=await engine({action:'render',media:'files',path:file,metadata,inputs:[{dataset_id:'iris',label:'Public iris',path:file,metadata}],config:lifecycle.initialConfig(),patch:def.patch,out});
 s.config=result.config;s.artifact={...result,out,id:randomUUID(),createdAt:Date.now(),datasetId:'iris',datasetIds:['iris']};figures.commit(s,s.artifact);return s.artifact;
}
function adapter(extra={}){return create({root:()=>dataRoot,paths,engine,figures,saveSessions:async()=>{},...extra});}
test('reference-only chat remains a meaningful draft',()=>{const s=session();s.title='新聊天';s.datasetEntries=[];s.datasetId=null;assert(lifecycle.isBlank(s));s.referenceStyleImages=[{referenceId:'ref'}];assert(!lifecycle.isBlank(s));});
test('appearance override clears conflicting fields explicitly and retains semantic text, ranges and positions',()=>{
 const patch=appearancePatch({style:{axes_gradient:['#FFF000','#000FFF'],series_styles:{curve:{color:'#333333',line_pt:3,visible:true}},component_styles:{x_label:{font_pt:18,text:'Actual (V)',color:'#CC0000',x:.5,y:.2}},xlabel:'Actual (V)',xlim:[0,20]}},style);
 assert.deepEqual(patch.style.series_styles.curve,{color:null,line_pt:null,visible:true});assert.equal(patch.style.component_styles.x_label.text,'Actual (V)');assert.equal(patch.style.component_styles.x_label.color,'#CC0000');assert.equal(patch.style.component_styles.x_label.x,.5);assert.equal(patch.style.axes_gradient,null);assert(!('xlabel' in patch.style));assert(!('xlim' in patch.style));
});
test('native preview is disposable; apply preserves measurements and labels, verifies export proof and commits exactly once',async()=>{
 await fs.mkdir(dataRoot,{recursive:true});const s=session();await native(s);const before=structuredClone(s);let saves=0;const app=adapter({saveSessions:async()=>{saves++}});
 const p=await app.preview(s,{style,provenance},signal());assert.equal(saves,0);assert.deepEqual(s,before);assert((await fs.stat(p.png)).size>10000);assert(p.png.includes(path.join('cache','reference-style-previews')));assert(await app.cleanupPreview(p));await assert.rejects(fs.stat(p.png));assert(!await app.cleanupPreview({previewId:'not-owned'}));
 await app.apply(s,{style,provenance},signal());assert.equal(saves,1);assert.equal(s.versions.length,2);assert.notEqual(s.artifact.id,before.artifact.id);assert.equal(s.config.style.font_pt,10);assert.equal(s.config.style.xlabel,before.config.style.xlabel);assert.deepEqual(s.config.mapping,before.config.mapping);assert.equal(s.artifact.project.plot_data_sha256,before.artifact.project.plot_data_sha256);assert.equal((await verified(s.artifact.out)).project.referenceStyle.referenceSha256,provenance.referenceSha256);
 await engine({action:'bundle',artifact:s.artifact.out,target:path.join(dataRoot,'native-export'),formats:['png','svg']});assert.equal(JSON.parse(await fs.readFile(path.join(dataRoot,'native-export/metadata/provenance.json'))).referenceStyle.referenceSha256,provenance.referenceSha256);
 const sha=await require('../../app/data/storage.cjs').sha256File(path.join(root,'resources/research/iris.csv'));
 const extract=require('../../app/data/provenance.cjs').extract;
 const ids=new Set();
 for(const file of ['figures/figure.png','figures/figure.svg','metadata/provenance.json','data/plot_data.provenance.json']){
  const trace=extract(await fs.readFile(path.join(dataRoot,'native-export',file)));
  assert.equal(trace.sources[0].name,'iris.csv');assert.equal(trace.sources[0].sha256,sha);
  assert.equal(trace.reference.sha256,provenance.referenceSha256);ids.add(trace.id);
 }
 assert.equal(ids.size,1);
});
test('reference appearance keeps capacity and efficiency distinct and fits a long legend',async()=>{
 const s=session(),datasetId='paired-cell',file=path.join(root,'resources/samples/lgm50_paired.csv');
 const metadata=file.replace(/\.csv$/,'.metadata.json'),out=path.join(dataRoot,'projects',s.id,randomUUID());
 const result=await engine({action:'render',media:'files',path:file,metadata,
  inputs:[{dataset_id:datasetId,path:file,metadata}],config:s.config,patch:{
   plot_type:'cycling_ce',capacity_unit:'mAh',cycles:[2,3,4],
   style:{legend_labels:{'*':'LG M50 · measured discharge capacity or coulombic efficiency'}}
  },out});
 s.config=result.config;s.datasetId=datasetId;s.datasetEntries=[{id:datasetId}];
 s.artifact={...result,out,id:randomUUID(),createdAt:Date.now(),datasetId,datasetIds:[datasetId]};
 figures.commit(s,s.artifact);
 const draft={palette_colors:['#E8C4D8'],legend:'upper right',legend_font_pt:23,marker:'none',line_style:'-'};
 await adapter().apply(s,{style:draft,provenance:{...provenance,styleDefaults:draft}},signal());
 const scene=JSON.parse(await fs.readFile(path.join(s.artifact.out,'interaction.json'),'utf8'));
 const curve=axis=>scene.objects.find(o=>o.kind==='curve'&&o.axis_role===axis).current_style;
 const [x,y,w,h]=scene.objects.find(o=>o.id==='axes:0').bounds;
 const [lx,ly,lw,lh]=scene.objects.find(o=>o.id==='legend:0').bounds;
 assert.equal(s.config.style.legend,'upper right');
 assert.notEqual(curve('left').color,curve('right').color);
 assert.equal(curve('right').line_style,'--');
 assert(lx>=x&&ly>=y&&lx+lw<=x+w&&ly+lh<=y+h,'legend fits inside the plot');
 assert.equal(s.artifact.project.plot_data_sha256,result.project.plot_data_sha256);
});
test('reference bar gradients retain the measurements and reproduce as vectors',async()=>{
 const s=session();await native(s,'bar');const before=s.artifact;
 const draft={bar_gradient:['#FFFFFF','#D78BAE'],bar_edge_color:'#282028',bar_edge_pt:.5,legend:'upper right'};
 await adapter().apply(s,{style:draft,provenance:{...provenance,styleDefaults:draft}},signal());
 assert.equal(s.artifact.project.plot_data_sha256,before.project.plot_data_sha256);
 const svg=await fs.readFile(path.join(s.artifact.out,'figure.svg'),'utf8');
 assert.match(svg,/bar_gradient_0_0/);
 assert.doesNotMatch(svg,/<image\b/);
 const dest=path.join(dataRoot,'gradient-export');
 await engine({action:'bundle',artifact:s.artifact.out,target:dest,formats:['svg','pptx']});
 const checked=await verified(s.artifact.out);
 assert(checked.project.reproducibility.extra_files['code/appearance_artists.py']);
});
test('read-only, axis/style locks, scope failure and failed persistence leave original session and figure intact',async()=>{
 const s=session();await native(s);const app=adapter(),before=structuredClone(s);
 s.agentPermission='read_only';await assert.rejects(app.apply(s,{style,provenance},signal()),/只读/);s.agentPermission='workspace';
 s.editLocks={style:true};await assert.rejects(app.apply(s,{style,provenance},signal()),/锁定/);s.editLocks={axes:true};await assert.rejects(app.apply(s,{style,provenance},signal()),/锁定/);s.editLocks={};
 s.nativeAllowedDatasets=['foreign'];await assert.rejects(app.apply(s,{style,provenance},signal()),/范围/);delete s.nativeAllowedDatasets;
 const failed=adapter({saveSessions:async()=>{throw Error('test persistence failure')}});await assert.rejects(failed.apply(s,{style,provenance},signal()),/persistence/);assert.deepEqual(s,before);assert((await fs.stat(s.artifact.out)).isDirectory());
});
test('frozen composition updates chart copies atomically, retains raster/layout and independent source versions',async()=>{
 const s=session(),first=await native(s,'line');const firstFigure=s.activeFigureId;figures.create(s,'Second');const second=await native(s,'scatter'),secondFigure=s.activeFigureId;
 const raster=path.join(dataRoot,'raster');await fs.mkdir(raster);await fs.copyFile(path.join(first.out,'figure.png'),path.join(raster,'raw.png'));await fs.writeFile(path.join(raster,'metadata.json'),JSON.stringify({title:'Synthetic raster',source_url:'test-only',license:'self-generated'}));
 figures.create(s,'Frozen composition');const layout={columns:2,width_mm:180,height_mm:150,labels:true},panels=[{figure_id:firstFigure,artifact_id:first.id,label:'a'},{figure_id:secondFigure,artifact_id:second.id,label:'b'},{dataset_id:'raster',label:'c'}];
 const config={...lifecycle.initialConfig(),plot_type:'composition',composition:{panels,layout}},out=path.join(dataRoot,'projects',s.id,randomUUID());
 const result=await engine({action:'compose',sources:[{artifact:first.out,figure_id:firstFigure,artifact_id:first.id,title:'First',label:'a'},{artifact:second.out,figure_id:secondFigure,artifact_id:second.id,title:'Second',label:'b'},{dataset_id:'raster',image:path.join(raster,'raw.png'),raw:path.join(raster,'raw.png'),metadata:path.join(raster,'metadata.json'),title:'Raw image',label:'c'}],layout,config,out});
 s.config=config;s.artifact={...result,out,id:randomUUID(),createdAt:Date.now()};figures.commit(s,s.artifact);const old=structuredClone(s),oldImage=await fs.readFile(path.join(out,'panels/3/figure.png'));
 // Source figure now has a newer in-memory version; the composition must keep its frozen one.
 s.figures.find(f=>f.id===firstFigure).artifact={...first,id:'newer-independent-version'};
 const independent=s.figures.filter(f=>f.id!==s.activeFigureId).map(f=>[f.id,f.artifact.id,f.versions.length]);
 await adapter().apply(s,{style,provenance},signal());assert.deepEqual(s.config.composition.layout,layout);assert.deepEqual(s.config.composition.panels.map(p=>p.label),['a','b','c']);assert.deepEqual(s.figures.filter(f=>f.id!==s.activeFigureId).map(f=>[f.id,f.artifact.id,f.versions.length]),independent);assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'panels/3/figure.png')),oldImage);
 const p=await verified(s.artifact.out);assert.equal(p.project.referenceStyle.compositionMode,'frozen-panels-only');assert.equal(p.project.referenceStyle.panels[0].sourceArtifactId,first.id);assert.equal(p.project.referenceStyle.panels[2].changed,false);
 for(const i of [1,2]){const a=JSON.parse(await fs.readFile(path.join(out,'panels',String(i),'project.json'))),b=JSON.parse(await fs.readFile(path.join(s.artifact.out,'panels',String(i),'project.json')));assert.equal(a.plot_data_sha256,b.plot_data_sha256);}
 await engine({action:'bundle',artifact:s.artifact.out,target:path.join(dataRoot,'compose-export'),formats:['png','svg','pptx']});
 // Break a frozen panel's proof: no partial new composition may be committed.
 const original=structuredClone(s),file=path.join(s.artifact.out,'panels/2/plot_data.csv');await fs.writeFile(file,'tampered');await assert.rejects(adapter().apply(s,{style,provenance},signal()),/校验/);assert.deepEqual(s,original);
});
test('custom figure uses the real OS sandbox, preserves immutable input hashes and original script style context',async()=>{
 if(process.platform!=='darwin')return;
 const s=session(),out=path.join(dataRoot,'projects',s.id,randomUUID()),inputs=[{id:'iris',title:'Public iris',path:path.join(root,'resources/research/iris.csv'),metadata:path.join(root,'resources/research/iris.metadata.json')}];
 const code="df=data['iris']\nfig,ax=plt.subplots()\nax.plot(df['sepal_length_cm'],df['petal_length_cm'],label='Actual flowers')\nax.set(xlabel='Sepal length (cm)',ylabel='Petal length (cm)',xlim=(0,10),ylim=(0,10))\nax.legend()\nassert style.get('font_pt')==8\n";
 const result=await require('../../app/figures/code-plot.cjs').execute({paths,job:path.join(dataRoot,'cache/code-jobs',randomUUID()),out,inputs,code,style:{font_pt:8},signal:signal()});
 s.config=result.config;s.artifact={...result,out,id:randomUUID(),createdAt:Date.now(),datasetId:'iris',datasetIds:['iris']};figures.commit(s,s.artifact);const before=structuredClone(s);
 await adapter().apply(s,{style,provenance},signal());assert.equal(s.config.style.font_pt,10);assert.equal(JSON.parse(await fs.readFile(path.join(s.artifact.out,'request.json'))).style.font_pt,8);assert.deepEqual(s.artifact.project.inputs.map(x=>x.input_sha256),before.artifact.project.inputs.map(x=>x.input_sha256));assert((await fs.readFile(path.join(s.artifact.out,'plot.py'),'utf8')).startsWith(code));await verified(s.artifact.out);
 await engine({action:'bundle',artifact:s.artifact.out,target:path.join(dataRoot,'custom-export'),formats:['png','svg','pdf']});
 await fs.mkdir(path.join(root,'outputs/v'+version),{recursive:true});
 await fs.writeFile(path.join(root,'outputs/v'+version+'/reference-application-verification.json'),JSON.stringify({passed:true,dataRoot,modelCalls:false,native:'real deterministic render',custom:'real macOS sandbox',composition:'real frozen source panels with unchanged raster and independent versions',previewNoCommit:true,persistenceRollback:true,proofExports:true},null,2));
});
