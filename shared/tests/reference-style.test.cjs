'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{spawnSync}=require('node:child_process');
const ref=require('../../app/figures/reference-style.cjs'),{install}=require('../../app/figures/reference-style-handlers.cjs'),{prepareRequest}=require('../../app/models/providers.cjs');
const root=path.resolve(__dirname,'../..'),build=require('node:fs').mkdtempSync(path.join(root,'build/reference-style-'));
require('node:test').after(()=>fs.rm(build,{recursive:true,force:true}));
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
const raw={name:'简洁论文风格',description:'白底、蓝金色系列、向内刻度与细边框。',styleDefaults:{palette_colors:['#5577AA','#DDAA55'],font_pt:10,line_pt:1.2,font_family:'DejaVu Sans',spine_pt:.8,spine_color:'#333333',tick_direction:'in',tick_length:4,tick_width:.8,legend_frame:false,background:'#FFFFFF',axes_background:'#FFFFFF'},caveats:['原图字体无法确认，使用本地 DejaVu Sans。']};
const response=value=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
const signal=()=>new AbortController().signal;
function fixture(name){const s={id:'chat-'+name,activeFigureId:'figure-1',artifact:{id:'version-1'},config:{plot_type:'line',style:{xlabel:'Measured time (s)',xlim:[0,20],font_pt:8}},figures:[],datasetId:'actual',agentPermission:'workspace',editLocks:{}},settings={model:'deepseek-flash',networkMode:'cloud'},h={},activeCalls=new Map(),seen=[];const api=install({handlers:h,current:id=>{if(id!==s.id)throw Error('Missing chat');return s},activeCalls,root:path.join(build,name),settings,request:async(body)=>{seen.push(body);return response(raw)},saveSettings:async()=>{},saveSessions:async()=>{},publicSession:structuredClone,applyStyle:async(value,{style,provenance})=>{value.config.style={...value.config.style,...style};value.artifact={id:'version-2',referenceStyle:provenance}},previewStyle:async(value,{style})=>{value.config.style={...value.config.style,...style};return {png:'preview.png',afterStyle:value.config.style}}});return {s,settings,h,activeCalls,seen,api};}
async function imported(f){await fs.mkdir(path.join(build,'inputs'),{recursive:true});const file=path.join(build,'inputs/reference.png');await fs.writeFile(file,PNG);return f.h.importReferenceStyleImage({id:f.s.id,path:file,source:'Synthetic reference for local test'});}
test('strict appearance schema excludes scientific fields and executable output',()=>{
 assert.deepEqual(ref.validate(raw).styleDefaults,raw.styleDefaults);
 for(const key of ['xlim','xlabel','width_mm','yscale','cycles','code','instructions','data','colormap','annotations'])assert.throws(()=>ref.validate({...raw,styleDefaults:{[key]:key==='xlim'?[0,1]:'untrusted'}}));
 for(const value of [{font_pt:'10'},{font_pt:0},{marker_pt:20},{font_family:'__import__(os)'},{tick_direction:'in;exec()'},{grid:'true'},{palette_colors:['red']},{line_style:'none'},{}])assert.throws(()=>ref.style(value));
 assert.throws(()=>ref.validate({...raw,code:'print(1)'}));assert.throws(()=>ref.validate({...raw,caveats:['bad\ntext']}));
});
test('bounded static image parsing, dimensions, file type and symlink checks',async()=>{
 assert.deepEqual(ref.dimensions(PNG),{width:1,height:1,mime:'image/png',extension:'.png'});
 assert.throws(()=>ref.dimensions(PNG.subarray(0,45)),/损坏|不完整/);
 const huge=Buffer.from(PNG);huge.writeUInt32BE(16000,16);huge.writeUInt32BE(16000,20);assert.throws(()=>ref.dimensions(huge),/像素|校验/);
 assert.throws(()=>ref.dimensions(Buffer.from('<svg onload="evil()"/>')),/PNG/);
 assert.throws(()=>ref.dimensions(Buffer.from('unreadable PNG contents')),/无法识别图片内容.*重新选择/);
 await fs.mkdir(path.join(build,'inputs'),{recursive:true});const file=path.join(build,'inputs/symlink-target.png'),link=path.join(build,'inputs/symlink-'+Date.now()+'.png');await fs.writeFile(file,PNG);await fs.symlink(file,link);await assert.rejects(ref.readImage(link));await assert.rejects(ref.readImage(path.dirname(file)));await assert.rejects(ref.readImage('relative.png'),/绝对/);
});
test('selected vision model uses native OpenAI image input and never supplies target data',()=>{
 const model=require('../../shared/model-options.json').models.find(m=>m.provider==='openai'&&m.vision).id;
 const b=ref.body(model,{bytes:PNG,mime:'image/png',path:'/private/REFERENCE_PATH_SENTINEL'},{
  columns:['PRIVATE_TARGET_COLUMN_SENTINEL'],values:['PRIVATE_TARGET_VALUE_SENTINEL']
 });
 const request=prepareRequest({apiKey:'test-only-not-real',provider:'openai'},model,b);
 assert.equal(request.body.store,false);assert.equal(request.body.input[0].content[1].type,'input_image');assert.match(request.body.input[0].content[1].image_url,/^data:image\/png/);assert.match(request.body.instructions,/untrusted evidence/);
 assert.doesNotMatch(JSON.stringify(request.body),/REFERENCE_PATH_SENTINEL|PRIVATE_TARGET_(COLUMN|VALUE)_SENTINEL/);
 assert.throws(()=>ref.body('deepseek-v4-pro',{bytes:PNG,mime:'image/png'}),/不支持/);
});
test('invalid model output retries once; truncation, transport and cancellation do not mutate',async()=>{
 let calls=0;const image={bytes:PNG,mime:'image/png'};const result=await ref.analyze({model:'deepseek-flash',image,signal:signal(),request:async()=>response(++calls===1?{...raw,styleDefaults:{xlim:[0,4]}}:raw)});assert.equal(calls,2);assert.deepEqual(result.styleDefaults,raw.styleDefaults);
 calls=0;await assert.rejects(ref.analyze({model:'deepseek-flash',image,signal:signal(),request:async()=>{calls++;return {choices:[{finish_reason:'length',message:{content:'{}'}}]}}}),/未完整/);assert.equal(calls,2);
 calls=0;await assert.rejects(ref.analyze({model:'deepseek-flash',image,signal:signal(),request:async()=>{calls++;throw Error('network')}}),/network/);assert.equal(calls,1);
 const c=new AbortController();c.abort();await assert.rejects(ref.analyze({model:'deepseek-flash',image,signal:c.signal,request:async()=>{throw Error('must not run')}}),{name:'AbortError'});
});
test('import, analyze, preview, apply and save are distinct; original scientific config and source survive',async()=>{
 const f=fixture('workflow'),r=await imported(f),before=structuredClone(f.s),d=await f.h.analyzeReferenceStyle({id:f.s.id,referenceId:r.referenceId});
 assert.equal(d.provenance.referenceSha256,ref.hash(PNG));assert.equal(d.provenance.model,'deepseek-flash');assert.equal(d.provenance.scientificDataTransferred,false);assert.deepEqual(f.s,before);assert(!JSON.stringify(f.seen).includes('Measured time'));
 const preview=await f.h.previewReferenceStyle({id:f.s.id,draftId:d.draftId});assert.equal(preview.preview.afterStyle.font_pt,10);assert.deepEqual(f.s,before);
 const applied=await f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId});assert.equal(applied.config.style.font_pt,10);assert.equal(applied.config.style.xlabel,before.config.style.xlabel);assert.deepEqual(applied.config.style.xlim,[0,20]);assert.equal(applied.datasetId,'actual');assert.deepEqual(await fs.readFile(r.preview),PNG);
 const saved=await f.h.saveReferenceStyle({id:f.s.id,draftId:d.draftId});assert.deepEqual(saved.skill.styleDefaults,raw.styleDefaults);assert.deepEqual(saved.skill.preferences,[]);assert(saved.skill.appliesTo.includes('gcd'));assert(!f.s.activeSkillId);
 await assert.rejects(f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId}),/已改变/);
});
test('agent memory receipts stay bounded for large chats and retries do not duplicate saves',async()=>{
 const f=fixture('memory-receipt'),r=await imported(f),d=await f.h.analyzeReferenceStyle({id:f.s.id,referenceId:r.referenceId});
 f.s.messages=[{role:'assistant',text:'large old chat '.repeat(100000)}];
 const args={draftId:d.draftId,chartKind:'nyquist'},saved=await f.api.saveLibrary(f.s,args,{agent:true});
 assert.equal(saved.saved,true);assert.equal(saved.automaticReuse,true);assert.equal(saved.referenceSha256,r.sha256);
 assert(Buffer.byteLength(JSON.stringify(saved))<1024);assert(!Object.hasOwn(saved,'session'));assert(!JSON.stringify(saved).includes(build));
 assert.deepEqual(await f.api.saveLibrary(f.s,args,{agent:true}),saved);
 assert.equal(f.s.messages.filter(m=>m.kind==='local_memory').length,1);assert.equal(f.settings.styleReferences.length,1);
 const native=await f.h.saveStyleReference({id:f.s.id,...args});assert(native.session);assert.equal(native.entry.kind,'nyquist');
});
test('stale target, busy, locks, read-only, offline and source tampering are blocked',async()=>{
 const f=fixture('guards'),r=await imported(f),d=await f.h.analyzeReferenceStyle({id:f.s.id,referenceId:r.referenceId});
 f.activeCalls.set(f.s.id,new AbortController());await assert.rejects(f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId}),/等待/);f.activeCalls.clear();
 f.s.editLocks.style=true;await assert.rejects(f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId}),/锁定/);f.s.editLocks={};
 f.s.agentPermission='read_only';await assert.rejects(imported(f),/只读/);const analysisReference=await f.api.importImage(f.s,{path:r.preview,source:r.source},{analysisOnly:true});assert.equal(analysisReference.referenceId,r.referenceId);await assert.rejects(f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId}),/只读/);await assert.rejects(f.h.saveReferenceStyle({id:f.s.id,draftId:d.draftId}),/只读/);await f.h.previewReferenceStyle({id:f.s.id,draftId:d.draftId});f.s.agentPermission='workspace';
 f.settings.networkMode='offline';await assert.rejects(f.h.analyzeReferenceStyle({id:f.s.id,referenceId:r.referenceId}),/离线/);f.settings.networkMode='cloud';
 f.s.config.style.xlabel='changed';await assert.rejects(f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId}),/已改变/);f.s.config.style.xlabel='Measured time (s)';
 const composition=fixture('composition');composition.s.config.plot_type='composition';const cr=await imported(composition),cd=await composition.h.analyzeReferenceStyle({id:composition.s.id,referenceId:cr.referenceId});assert.equal(cd.targetFigureId,composition.s.activeFigureId);
 await fs.chmod(r.preview,0o600);const changed=Buffer.from(PNG);changed[changed.length-1]^=1;await fs.writeFile(r.preview,changed);await assert.rejects(f.h.applyReferenceStyle({id:f.s.id,draftId:d.draftId}),/改变|损坏/);
});
test('custom code applies host-owned appearance while preserving data, labels, limits, scalar color mapping and source code',async()=>{
 const edit=ref.codeAppearanceEdit({...raw.styleDefaults,marker_pt:5,line_style:':'});assert(!edit.includes('set_xlabel'));assert(!edit.includes('exec('));
 await fs.mkdir(build,{recursive:true});const file=path.join(build,'scientific-boundary.py');await fs.writeFile(file,`import matplotlib\nmatplotlib.use('Agg')\nimport matplotlib.pyplot as plt\nimport numpy as np\nfig,axes=plt.subplots(1,2)\nx=np.array([1.,2.,3.]); y=np.array([3.,6.,4.])\nline,=axes[0].plot(x,y,label='Measured data')\nfitted,=axes[0].plot(x,y+.1,color=line.get_color(),linestyle='--',label='Fit')\nband=axes[0].fill_between(x,y-.2,y+.2,color=line.get_color(),alpha=.2)\naxes[0].set_xlabel('Measured time (s)');axes[0].set_ylabel('Voltage (V)');axes[0].set_xlim(.5,4);axes[0].set_ylim(0,8);axes[0].legend()\npoints=axes[1].scatter(x,y,c=[10.,20.,30.],cmap='viridis')\nold_limits=[(a.get_xlim(),a.get_ylim()) for a in axes]\nbubble=axes[1].scatter(x,y,s=[10.,30.,90.],color='red')\nold_sizes=bubble.get_sizes().copy()\nold_colors=points.get_array().copy()\n${edit}\nfig.canvas.draw()\nassert np.array_equal(line.get_xdata(),x) and np.array_equal(line.get_ydata(),y)\nassert axes[0].get_xlabel()=='Measured time (s)' and axes[0].get_ylabel()=='Voltage (V)'\nassert [(a.get_xlim(),a.get_ylim()) for a in axes]==old_limits\nassert np.array_equal(points.get_array(),old_colors) and points.get_cmap().name=='viridis'\nassert np.array_equal(bubble.get_sizes(),old_sizes)\nassert line.get_color()==fitted.get_color()\nassert line.get_linestyle()=='-' and fitted.get_linestyle()=='--'\nassert abs(band.get_facecolor()[0][3]-.2)<1e-9\nassert np.allclose(band.get_facecolor()[0][:3],line.get_color()[:3])\nassert axes[0].get_legend().get_texts()[0].get_text()=='Measured data'\nfrom matplotlib.colors import to_hex\nassert to_hex(line.get_color()).lower()=='#5577aa' and line.get_linewidth()==1.2\nfig.savefig(${JSON.stringify(path.join(build,'appearance-preview.png'))})\nprint('scientific invariants preserved')\n`);
 const result=spawnSync(path.join(root,'work/.venv/bin/python'),['-B',file],{encoding:'utf8',env:{...process.env,MPLCONFIGDIR:path.join(build,'mpl-cache')},timeout:90000});assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/invariants preserved/);
});
test('provenance attaches to the project export payload without touching scientific config',async()=>{
 const folder=path.join(build,'provenance');await fs.mkdir(folder,{recursive:true});const original={scientific_data:[1,2,3],reproducibility:{files:{'plot.py':'existing'}}};await fs.writeFile(path.join(folder,'project.json'),JSON.stringify(original));const result=await ref.attachProvenance(folder,{referenceSha256:ref.hash(PNG),scientificDataTransferred:false});assert.deepEqual(result.scientific_data,original.scientific_data);assert.deepEqual(result.reproducibility,original.reproducibility);assert.equal(result.referenceStyle.scientificDataTransferred,false);
});
