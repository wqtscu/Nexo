'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {eligible,validPlan,calculate}=require('../../app/analysis/attachment-measures.cjs');
const {scope}=require('../../app/research/handoff-scope.cjs');
const {root,build}=require('./test-paths.cjs');
const text='按整表统计样品 A 组最大值与编号，JSON 键为 peak, sample';
const columns=['id','group','value'];
const metrics=[{key:'peak',op:'max',column:'value',where:[['group','=','A']]},
 {key:'sample',op:'argmax',column:'value',by:'id',tie:'id',where:[['group','=','A']]}];
test('table questions do not take over imports, edits or ambiguous scopes',()=>{
 assert(eligible(text));
 for(const prompt of ['统计第一列','画图并计算整表最大值','导入后计算整表均值','上次怎么做的？'])assert(!eligible(prompt));
 assert(validPlan(text,columns,metrics));
 for(const alternative of [[metrics[0]],[metrics[0],metrics[0]],[{...metrics[0],where:[['group','=','B']]},metrics[1]],
  [{...metrics[0],op:'exec'},metrics[1]],[metrics[0],{...metrics[1],by:'missing'}],
  [{...metrics[0],code:'forbidden'},metrics[1]]])assert(!validPlan(text,columns,alternative));
});
test('the planner sees only the question and headers, never raw rows or the path',async()=>{
 let reads=0,requests=0;
 const opts={signal:new AbortController().signal,slot:{id:'x',name:'private-path.csv'},text,
  read:async(name,args)=>{
   reads++;
   if(name==='measure_columns')return {mode:'labels',sha256:'frozen',columns};
   assert.equal(args.sha256,'frozen');
   return {values:{peak:13.25,sample:2079},rows:5,sha256:'frozen'};
  },
  request:async body=>{
   requests++;
   assert.deepEqual(JSON.parse(body.messages[1].content),{columns,question:text});
   assert(!JSON.stringify(body).includes('private-path'));
   return {choices:[{message:{content:JSON.stringify({metrics})}}]};
  }};
 const r=await calculate(opts);
 assert.deepEqual(JSON.parse(r.answer),{peak:13.25,sample:2079});
 assert.equal(r.proof.sha256,'frozen');assert.equal(reads,2);assert.equal(requests,1);
 assert.equal(await calculate({...opts,read:async()=>({mode:'none'})}),undefined);
 assert.equal(requests,1);
});
test('full file evaluation checks digest, row shape, missing data, ties and categorical filters',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'metrics-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'batch.csv');
 const raw='id,group,value\n4,A,9\n2,A,9\n\n1,A,NA\n5,B,27\n6,B,13\n';
 await fs.writeFile(file,raw);
 const digest=crypto.createHash('sha256').update(raw).digest('hex');
 const python=process.env.VOLTF_PYTHON||'python3';
 const evaluate=(ms,hash=digest)=>JSON.parse(execFileSync(python,['-B','-c',
  'import json,sys;from table_measures import evaluate;print(json.dumps(evaluate(sys.argv[1],sys.argv[2],json.loads(sys.argv[3]))))',
  file,hash,JSON.stringify(ms)],{cwd:path.join(root,'backend'),stdio:['ignore','pipe','pipe']}));
 const r=evaluate([...metrics,{key:'count',op:'count',where:[['value','>=',9]]},{key:'blank',op:'missing',column:'value'},
  {key:'avg',op:'mean',column:'value',where:[['group','=','B']]},{key:'middle',op:'median',column:'value'}]);
 assert.deepEqual(r.values,{peak:9,sample:2,count:4,blank:1,avg:20,middle:11});assert.equal(r.rows,5);
 assert.equal(r.metrics[1].record,2);assert.equal(r.metrics[1].ties,2);
 assert.throws(()=>evaluate(metrics,'changed'));
 assert.throws(()=>evaluate([{key:'z',op:'mean',column:'value',where:[['id','<',0]]}]));
 assert.throws(()=>evaluate([{key:'z',op:'max',column:'group'}]));
 assert.throws(()=>evaluate([{key:'z',op:'max',column:'value',code:'unsupported'}]));
 assert.equal(await fs.readFile(file,'utf8'),raw);
});
test('handoff drafts restrict execution and require the selected record revision in each language',()=>{
 const labels=require('../../shared/locales/ui.json');
 for(const lang of Object.values(labels)){
  const footer=lang['只把有出处的观察写作事实，标明来源和版本。分开列出假设和证据缺口。不查文献，不联网搜索。仅作分析，不写入档案，不执行设备操作。'];
  const selected=lang['仅核对以下记录。版本不符时请标为待复核。'];
  const project=lang['只查当前项目有权访问的本地实验记录，核对相关条件和批次。'];
  const limited=scope(selected+'\n• Phase · v7 · r-17\n\n'+footer);
  assert(limited.allows('read_record',{record_id:'r-17'}));limited.verify('r-17',7);
  assert.throws(()=>limited.verify('r-17',8));
  assert(!limited.allows('read_record',{record_id:'other'}));
  for(const name of ['query_records','edit_research_workspace','build_local_app','discover_papers','run_installed_agent','search_files'])assert(!limited.allows(name));
  assert(scope(project+'\n\n'+footer).allows('query_records'));
  assert(!scope(footer).allows('query_records'));
 }
 assert.equal(scope('plain research chat'),undefined);
});
test('paired comparisons, compound keys, group completeness and derived peaks are measured locally',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'groups-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const pathIn=path.join(dir,'levels.csv');
 const data='rep,batch,a,b\n1,A,2,3\n2,A,5,3\n3,B,2,3\n4,B,2.0,3\n5,C,NA,NA\n';
 await fs.writeFile(pathIn,data);
 const digest=crypto.createHash('sha256').update(data).digest('hex');
 const call=(metrics,derive=[],group=null)=>JSON.parse(execFileSync(process.env.VOLTF_PYTHON||'python3',['-B','-c',
  'import json,sys;from table_measures import evaluate;print(json.dumps(evaluate(sys.argv[1],sys.argv[2],*json.loads(sys.argv[3]))))',
  pathIn,digest,JSON.stringify([metrics,derive,group])],{cwd:path.join(root,'backend'),stdio:['ignore','pipe','pipe']}));
 const r=call([{key:'missing',op:'count',any:[['a','missing',null],['b','missing',null]]},
  {key:'paired',op:'count',where:[['a','>',{column:'b'}]]},
  {key:'distinct',op:'unique_count',columns:['batch','a','b']},
  {key:'extra',op:'duplicates',columns:['batch','a','b']},
  {key:'change',op:'difference',left:{op:'mean',column:'a',where:[['batch','=','A']]},right:{op:'mean',column:'a',where:[['batch','=','B']]}},
  {key:'contribution',op:'argmax',column:'total',by:'share'}],
  [{key:'total',op:'sum',columns:['a','b']},{key:'share',op:'percent',columns:['a','total']}]);
 assert.deepEqual(r.values,{missing:1,paired:1,distinct:4,extra:1,change:1.5,contribution:62.5});
 assert.equal(r.metrics.at(-1).record,2);
 assert.equal(r.metrics[4].left.matched,2);
 const g=call([{key:'n',op:'count',where:[['size','=',2]]},{key:'peak',op:'max',column:'highest'}],[],
  {by:['batch'],metrics:[{key:'size',op:'count'},{key:'highest',op:'max',column:'rep'}]});
 assert.deepEqual(g.values,{n:2,peak:5});assert.equal(g.rows,5);assert.equal(g.grouped,true);
 const complete=call([{key:'n',op:'count'}],[],{by:['batch'],complete:['rep',1,2],metrics:[{key:'size',op:'count'}]});
 assert.equal(complete.values.n,1);
 const paired=['rep','a'];
 assert.deepEqual(call(['slope','intercept','paired_count'].map(op=>({op,key:op,columns:paired}))).values,
  {slope:-0.3, intercept:3.5, paired_count:4});
 assert.throws(()=>call([{key:'m',op:'slope',columns:['b','a']}]));
 assert.throws(()=>call([{key:'m',op:'max_change',column:'a'}]));
 const seq=call(['max_change','mean_abs_change'].map(op=>({key:op,op,column:'rep'})));
 assert.deepEqual(seq.values,{max_change:1,mean_abs_change:1});
 assert.equal(seq.metrics[0].record,2);
 assert.equal(call([{key:'k',op:'per_mille',left:{op:'count'},right:{op:'sum',column:'rep'}}]).values.k,1000/3);
 assert.throws(()=>call([{key:'bad',op:'ratio',left:{op:'count'},right:{op:'count',where:[['rep','>',5]]}}]));
});
test('handoff notes stay on one complete, version-matched page',async()=>{
 const {withNotes}=require('../../app/research/handoff-scope.cjs');
 const page={records:[{id:'r',revision:3}]};
 const note={id:'r',revision:3,notes:'Repeat at the same speed',contentSHA256:'f'.repeat(64)};
 const ready=await withNotes(page,async()=>note);
 assert.equal(ready.records[0].notes,note.notes);
 assert.equal(ready.records[0].contentSHA256,note.contentSHA256);
 for(const change of [{revision:4},{id:'other'},{has_more:true},{contentSHA256:''},{notes:'X'.repeat(16000)}]){
  assert.equal(await withNotes(page,async()=>({...note,...change})),page);
 }
 for(const change of [{offset:1},{has_more:true},{records:Array(9).fill(page.records[0])}]){
  const incomplete={...page,...change};
  assert.equal(await withNotes(incomplete,async()=>assert.fail('must not read more records')),incomplete);
 }
});
test('nearest rank, signed relative changes and individual observations with group summaries',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'metrics-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'process.csv');
 const data='batch,reading\n'+Array.from({length:100},(_,i)=>(i<50?'A':'B')+','+(100-i)+'\n').join('');
 await fs.writeFile(file,data);
 const hash=crypto.createHash('sha256').update(data).digest('hex');
 const run=(metrics,group=null)=>JSON.parse(execFileSync(process.env.VOLTF_PYTHON||'python3',['-B','-c',
  'import json,sys;from table_measures import evaluate;print(json.dumps(evaluate(sys.argv[1],sys.argv[2],*json.loads(sys.argv[3]))))',
  file,hash,JSON.stringify([metrics,[],group])],{cwd:path.join(root,'backend'),stdio:['ignore','pipe','pipe']}));
 const nearest={key:'q',op:'nearest_rank',column:'reading',p:0.07};
 const change={key:'delta',op:'percent_change',left:{op:'last',column:'reading'},right:{op:'first',column:'reading'}};
 const byBatch={by:['batch'],metrics:[{key:'total',op:'sum',column:'reading'}]};
 const peak={key:'peak',op:'max',column:'total'};
 const r=run([{...nearest,source:'rows'},{...change,source:'rows'},peak],byBatch);
 assert.deepEqual(r.values,{q:7,delta:-99,peak:3775});
 assert.deepEqual([r.metrics[0].rank,r.metrics[0].record,r.metrics[2].record],[7,94,1]);
 assert.equal(r.rows,100);
 for(const p of [0,-1,1.01,'0.5',true])assert.throws(()=>run([{...nearest,p}]));
 assert.throws(()=>run([{...change,source:'rows'}]));
 assert.throws(()=>run([{...peak,source:'rows'}],byBatch));
 const cols=['batch','reading'];
 assert(validPlan('不插值，向上取整',cols,[nearest]));
 assert(!validPlan('线性插值',cols,[nearest]));
 assert(!validPlan('不插值',cols,[{...nearest,p:0}]));
 const rows={key:'n',op:'count',where:[['reading','>',0]],source:'rows'};
 assert(validPlan('大于零',['batch','total'],[peak,rows],cols));
 assert(!validPlan('大于零',['batch','total'],[peak,{...rows,source:'other'}],cols));
 assert(!validPlan('大于零',['batch','total'],[peak,{...rows,where:[['total','>',0]]}],cols));
});
