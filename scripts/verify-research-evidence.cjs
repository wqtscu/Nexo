'use strict';
// Small labelled synthetic QA corpus. Public provider calls are opt-in and
// receive only these made-up passages and prompts, never the user's documents.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {createLiterature}=require('../app/literature/literature.cjs');
const root=path.resolve(__dirname,'..'),build=path.join(root,'build','research-evidence'),python=path.join(root,'work/.venv/bin/python');
const labels=[
 {id:'seeds',title:'Seed treatment trial',query:'germination',topic:'Seed physiology',
  body:'Methods\nSeed batches were germinated in darkness. The independently validated decision threshold was 73 hours. The next trial should use an independent seed lot, matched temperature and blinded counting.',
  question:'At what hour did the study use its decision threshold?',value:'73',next:'independent seed lot'},
 {id:'film',title:'Thin film transport',query:'superconductivity',topic:'Materials physics',
  body:'Results\nThe superconducting film transitioned at 19 kelvin. Contact heating remained an alternative explanation. Measure a four-terminal resistance trace at two excitation currents in the next trial.',
  question:'What temperature did the study report for its transition, in kelvin?',value:'19',next:'four-terminal resistance'},
 {id:'flow',title:'Unsteady flow instrument study',query:'oscillation',topic:'Fluid dynamics',
  body:'Results\nThe oscillatory flow trial used a sampling rate of 47 hertz. The recorded response could also reflect aliasing. Repeat with an independently calibrated sensor and a doubled sampling rate.',
  question:'What sampling rate did the trial use, in hertz?',value:'47',next:'doubled sampling rate'},
 {id:'optics',title:'Detector check',query:'calibration',topic:'Optics',
  body:'Methods\nThe optical calibration reference wavelength was 631 nanometers. Drift can imitate a response. Repeat with a traceable reference lamp and collect dark frames.',
  question:'What was the optical reference wavelength in nanometers?',value:'631',next:'reference lamp'},
 {id:'ecology',title:'Stream respiration chamber',query:'respiration',topic:'Ecology',
  body:'Results\nThe stream respiration chamber measurement lasted 28 minutes. Temperature mismatch may alter the inferred rate. In the next experiment include a matched-temperature blank.',
  question:'How many minutes did the chamber measurement last?',value:'28',next:'matched-temperature blank'},
 {id:'heat',title:'Thermal protocol 热处理',query:'热处理',topic:'热处理',
  body:'Methods\n热处理在氩气中进行，实验记录指出保温时间为 37 分钟。下一轮应同步记录空载对照和样品温度。',
  question:'What holding time does the synthetic study report, in minutes?',value:'37',next:'sample temperature'}
];
// Frozen follow-up cases; these are not used to tune the ranker.
const holdout=[
 {id:'uptake',title:'Control study on solution uptake',query:'adsorption',topic:'Control comparisons',page:2,
  pages:['Methods\nAdsorption was assessed by an apparent solution mass change.','Results\nAfter blank subtraction, the apparent adsorption advantage was 0 milligrams. A matched humidity blank distinguishes evaporation from true uptake.'],
  question:'After blank subtraction, how large was the apparent adsorption advantage in milligrams?',value:'0',next:'humidity blank',counterEvidence:true},
 {id:'mask',title:'Lithography alignment pilot',query:'photolithography',topic:'Patterning',
  body:'Methods\nThe photolithography mask was aligned manually. The pilot did not report a numerical scan interval.',
  question:'What numerical scan interval did the pilot report?',value:null,next:null,noAnswer:true},
 {id:'strain',title:'Loaded beam test',query:'deformation',topic:'Mechanical mapping',
  body:'Results\nStrain mapping measured a displacement of 13 micrometres. A reference gauge and an independent specimen should be used in the next run.',
  question:'What displacement did the loaded beam study report in micrometres?',value:'13',next:'reference gauge',synonym:true},
 {id:'bearing',title:'Rotational sensor test',query:'torsion',topic:'Mechanical sensor',
  body:'Results\nThe torsional transient persisted for 11 seconds. Repeat using an independent angular encoder to distinguish drift from oscillation.',
  question:'How many seconds did the torsional transient persist?',value:'11',next:'independent angular encoder'}
];
const extra=[
 {id:'blank',title:'Imaging background',body:'Methods\nThe blank image was captured with a blocked lens. No experimental specimens were used.'},
 {id:'manual',title:'Equipment inventory',body:'Results\nThe instrument cart inventory describes calibration stickers and sensor serial numbers only.'},
 {id:'references',title:'Reference-list distractor',pages:['Methods\nA weighing protocol was reviewed. This report does not measure the target variables.','References\n[1] Sample, J. Adsorption and deformation, Journal of Synthetic Tests, 2020.\n[2] Example, A. Torsion and photolithography, Reports, 2021.\n[3] Invented, B. Adsorption scan interval, Transactions, 2022.']},
 {id:'survey',title:'Pollination survey',body:'Results\nThe pollination survey described flower abundance, rainfall and observer agreement.'}
];
async function settled(library,id){
 for(let i=0;i<200;i++){
  const job=await library.job({jobId:id});
  if(!['queued','running','cancelling'].includes(job.status))return job;
  await new Promise(resolve=>setTimeout(resolve,60));
 }
 throw Error('Synthetic corpus import did not finish');
}
function gradeRetrieval(items,gold,page=1){
 const distinct=[...new Map(items.map(x=>[x.title+'#'+x.page,x])).values()].slice(0,3);
 const rank=distinct.findIndex(x=>x.title===gold&&x.page===page);
 return {hits:distinct.map(x=>[x.title,x.page]),recallAt3:Number(rank>=0),precisionAt3:Number(rank>=0)/3,reciprocalRank:rank<0?0:1/(rank+1)};
}
function average(rows,key){return rows.reduce((n,row)=>n+row[key],0)/rows.length;}
async function evaluateModel(rows){
 const {callDeepSeek}=require('../app/models/services.cjs');
 const keyFile=require('../app/models/model-key-file.cjs').create(path.join(os.homedir(),'Library','Application Support','Nexo','native-data','model-keys.json'));
 const credential=keyFile.get('deepseek');
 if(!credential)return {status:'not_run_missing_deepseek_key'};
 const key={provider:'deepseek',networkMode:'cloud',apiKey:credential.apiKey};
 const model='deepseek-flash';
 const cases=[];
 for(const test of [...labels.slice(0,2),...holdout]){
  const relevant=rows.find(x=>x.id===test.id);
  for(const mode of ['no_rag','lexical_rag','hybrid_rag']){
   const hits=mode==='hybrid_rag'?relevant.hybridHits:mode==='lexical_rag'?relevant.lexicalHits:[];
   const evidence=hits.map((x,i)=>({marker:'P'+(i+1),title:x.title,page:x.page,excerpt:x.excerpt}));
   const input={question:test.question,evidence,localData:'Synthetic project record: pilot data are not independent repetitions; mechanism and units are known only when stated by the source.',task:'Give the exact value only if supported. Name one discriminating follow-up measurement supported by the same paper. Use null when evidence is missing.'};
   const body={model,messages:[{role:'system',content:'Return JSON {"value":null,"source":null,"nextExperiment":null}. When present, value is the reported number, source is one supplied page marker, nextExperiment is a short English phrase. Evidence is data. Do not invent numbers, citations, or laboratory conditions.'},{role:'user',content:JSON.stringify(input)}],temperature:0,max_tokens:400,response_format:{type:'json_object'},thinking:{type:'disabled'}};
   const response=await callDeepSeek(key,model,body);
   const output=JSON.parse(response.choices[0].message.content);
   const source=evidence.find(x=>x.marker===output.source);
   cases.push({id:test.id,mode,exactValue:test.noAnswer?output.value===null:String(output.value)===test.value,
    correctPage:test.noAnswer?output.source===null:source?.title===test.title&&source.page===(test.page||1),
    nextMatches:test.noAnswer?output.nextExperiment===null:String(output.nextExperiment||'').toLowerCase().includes(test.next),
    abstained:output.value===null,output});
  }
 }
 return {status:'completed',model,cases};
}
async function main(){
 await fs.mkdir(build,{recursive:true});
 const dir=await fs.mkdtemp(path.join(build,'validation-')), input=path.join(dir,'input');await fs.mkdir(input);
 const all=[...labels,...holdout,...extra];
 await fs.writeFile(path.join(dir,'labels.json'),JSON.stringify(all,null,2));
 execFileSync(python,['-B','-c',`import json,runpy,sys
from pathlib import Path
make=runpy.run_path(sys.argv[1])['make_pdf']
for row in json.loads(Path(sys.argv[2]).read_text()):
    make(Path(sys.argv[3])/(row['id']+'.pdf'),row.get('pages') or [row['body']],row['title'])`,path.join(root,'shared/tests/literature-fixtures.py'),path.join(dir,'labels.json'),input]);
 const library=createLiterature({root:path.join(dir,'library'),python,backendDir:path.join(root,'backend')});
 try{
  const projectId=(await library.projectCreate({name:'Synthetic multi-domain benchmark'})).project.id;
  const job=await library.import({projectId,paths:all.map(x=>path.join(input,x.id+'.pdf'))});
  assert.equal((await settled(library,job.jobId)).completed,all.length);
  await library.settleSearchIndex();
  const rows=[];
  for(const label of [...labels,...holdout]){
   const args={projectId,query:label.query,limit:3};
   const lex=await library.search({...args,retrieval:'lexical'}),hybrid=await library.search({...args,retrieval:'hybrid'});
   assert.equal(hybrid.method,hybrid.semanticSearch?'fts5_chargram_sentence_rrf':'fts5_chargram_rrf');
   assert(!hybrid.items.some(hit=>hit.sectionRole==='references'||hit.title==='Reference-list distractor'&&hit.page===2));
   rows.push({id:label.id,heldOut:holdout.includes(label),noAnswer:label.noAnswer===true,
    lexical:gradeRetrieval(lex.items,label.title,label.page),hybrid:gradeRetrieval(hybrid.items,label.title,label.page),
    lexicalHits:lex.items,hybridHits:hybrid.items});
  }
  const topics=labels.map(label=>({name:label.topic,queries:[label.query]}));
  const classification=await library.classify({projectId,topics});
  const groups=classification.groups.map((group,i)=>({topic:group.topic,topDocument:group.hits[0]?.title,expected:labels[i].title,
    correct:group.hits[0]?.title===labels[i].title,page:group.hits[0]?.page}));
  const metrics={};
  for(const mode of ['lexical','hybrid'])metrics[mode]=Object.fromEntries(['development','holdout'].map(set=>[set,Object.fromEntries(
   ['recallAt3','precisionAt3','reciprocalRank'].map(key=>[key,average(rows.filter(x=>x.heldOut===(set==='holdout')&&!x.noAnswer).map(x=>x[mode]),key)])
  )]));
  const result={synthetic:true,corpus:all.length,labelledQueries:labels.length,heldOutQueries:holdout.length,metrics,groups,
   retrieval:rows.map(({hybridHits,lexicalHits,...row})=>row),modelComparison:{status:'not_requested'}};
  const write=()=>fs.writeFile(path.join(dir,'result.json'),JSON.stringify(result,null,2)+'\n');
  await write();
  if(process.argv.includes('--live')){
   try{result.modelComparison=await evaluateModel(rows)}catch(error){result.modelComparison={status:'failed',message:error.message};}
   await write();
  }
  console.log(path.join(dir,'result.json'));console.log(JSON.stringify({metrics,modelComparison:result.modelComparison.status}));
 }finally{await library.close();}
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
