const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const {spawn}=require('node:child_process');
const {resolveRuntimePaths,resolvePython,workerLaunch}=require('../app/runtime/platform.cjs');

test('macOS uses one local runtime layout for development and portable bundles',()=>{
 for(const root of ['/研究/Nexo workspace','/Applications/Nexo.app/Contents/Resources/voltfigure-core']){
  const paths=resolveRuntimePaths({projectRoot:root,arch:'arm64'});
  assert.equal(paths.pythonDefault,root+'/runtime/darwin-arm64/python/bin/python3');
  assert.equal(paths.pythonDevelopment,root+'/work/.venv/bin/python');
  assert.equal(paths.worker,root+'/backend/worker.py');
  assert.equal(paths.assetsDir,root+'/resources');
 }
});

test('relative project paths and invalid architectures are rejected',()=>{
 assert.throws(()=>resolveRuntimePaths({projectRoot:'relative/project'}),/绝对/);
 assert.throws(()=>resolveRuntimePaths({projectRoot:'/project',arch:'../../other'}),/架构/);
});

test('Explicit Python override is authoritative and never silently falls back',async()=>{
 const paths=resolveRuntimePaths({projectRoot:'/project',arch:'arm64'}),attempts=[];
 const env={VOLTF_PYTHON:'/chosen interpreter/venv/bin/python',PATH:'/unrelated/python'};
 const command=await resolvePython({paths,env,canExecute:async f=>{attempts.push(f);return true}});
 assert.equal(command,env.VOLTF_PYTHON);assert.deepEqual(attempts,[env.VOLTF_PYTHON]);
 await assert.rejects(resolvePython({paths,env,canExecute:async()=>false}),{code:'PYTHON_NOT_FOUND'});
 await assert.rejects(resolvePython({paths,env:{VOLTF_PYTHON:'python3 -m anything'},canExecute:async()=>true}),/绝对/);
});

test('a provisioned development interpreter can be used when the macOS runtime is missing',async()=>{
 const paths=resolveRuntimePaths({projectRoot:'/project',arch:'arm64'});
 assert.equal(await resolvePython({paths,env:{},canExecute:async p=>p===paths.pythonDevelopment}),paths.pythonDevelopment);
});

test('Missing native runtime is actionable and does not search PATH or install packages',async()=>{
 const paths=resolveRuntimePaths({projectRoot:'/project',arch:'arm64'}),attempts=[];
 await assert.rejects(resolvePython({paths,env:{PATH:'/some/system/bin'},canExecute:async file=>{attempts.push(file);return false}}),/不会自动安装/);
 assert.deepEqual(attempts,[paths.pythonDefault,paths.pythonDevelopment]);
});

test('Worker launch preserves each path as one argument and puts caches in writable user data',async()=>{
 const paths=resolveRuntimePaths({projectRoot:'/A folder & 中文/Nexo',arch:'x64'}),env={PATH:'/usr/bin',PYTHONIOENCODING:'cp936'};
 const plan=await workerLaunch({paths,dataRoot:'/Users/Researcher/Application Support/Nexo',env,canExecute:async()=>true,canRead:async()=>true});
 assert.deepEqual(plan.args,[paths.worker]);assert.equal(plan.options.shell,false);
 assert.equal(plan.options.cwd,paths.coreRoot);assert.equal(plan.options.env.PYTHONUTF8,'1');assert.equal(plan.options.env.PYTHONIOENCODING,'utf-8');
 assert.equal(plan.options.env.MPLCONFIGDIR,'/Users/Researcher/Application Support/Nexo/font-cache');
 assert.equal(plan.options.env.VOLTF_SOURCE_DIR,paths.backendDir);assert.equal(plan.options.env.VOLTF_NOTICE_DIR,paths.docsDir);
 assert.equal(env.PYTHONIOENCODING,'cp936');assert(!Object.hasOwn(env,'MPLCONFIGDIR'));
});

test('Missing worker fails before launch without creating directories',async()=>{
 const paths=resolveRuntimePaths({projectRoot:'/project',arch:'arm64'});
 await assert.rejects(workerLaunch({paths,dataRoot:'/user-data',env:{},canRead:async()=>false,canExecute:async()=>true}),{code:'WORKER_NOT_FOUND'});
});

test('Actual local Python worker reads Unicode scientific headers through the shared launch plan',async t=>{
 const projectRoot=path.resolve(__dirname,'..'),paths=resolveRuntimePaths({projectRoot});
 try{await fs.access(paths.pythonDefault)}catch{t.skip('Local development Python is not provisioned');return}
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'voltfigure-platform-'));
 try{
  const dataRoot=path.join(temp,'用户 data'),source=path.join(temp,'测量 & values.csv');await fs.mkdir(dataRoot);
  await fs.writeFile(source,'时间 (s),信号 (mV)\n0,1.25\n1,2.5\n','utf8');
  const env={...process.env};delete env.VOLTF_PYTHON;
  const plan=await workerLaunch({paths,dataRoot,env});
  const answer=await new Promise((resolve,reject)=>{
   const child=spawn(plan.command,plan.args,plan.options);let output='',error='';
   const timer=setTimeout(()=>{child.kill();reject(Error('Local worker timed out'))},15000);
   child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
   child.stdout.on('data',text=>output+=text);child.stderr.on('data',text=>error+=text);
   child.on('error',e=>{clearTimeout(timer);reject(e)});
   child.on('close',code=>{clearTimeout(timer);if(code!==0)reject(Error(error||output));else{try{resolve(JSON.parse(output))}catch(e){reject(e)}}});
   child.stdin.end(JSON.stringify({action:'table_preview',path:source,limit:5}));
  });
  assert.equal(answer.ok,true);assert.deepEqual(answer.result.fields,['时间 (s)','信号 (mV)']);assert.equal(answer.result.preview[1]['信号 (mV)'],'2.5');
 }finally{await fs.rm(temp,{recursive:true,force:true})}
});
