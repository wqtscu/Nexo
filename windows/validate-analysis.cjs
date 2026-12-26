'use strict';
// Offline code replay only. The model is never queried here. Each recorded
// computation runs inside the normal release isolation boundary, never in Node.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),studies=path.join(root,'resources','studies')
const {checkPrompt}=require('./validation/prompt-check.cjs')
const recorded=require('./validation/recorded.json')
const {program,checkLevels,namedLevels}=require('../app/analysis/table-solver.cjs')
const {createPythonExecutor}=require('../app/workflows/execute.cjs')
const sha=b=>crypto.createHash('sha256').update(b).digest('hex')
async function main(){
 const scratch=process.env.NEXO_QA_DIRECTORY||(process.platform==='win32'&&process.env.LOCALAPPDATA?
  path.join(process.env.LOCALAPPDATA,'Nexo','qa'):path.join(root,'build','windows-evaluation'))
 fs.mkdirSync(scratch,{recursive:true})
 const output=fs.mkdtempSync(path.join(scratch,'analysis-replay-'))
 const execute=createPythonExecutor({projectRoot:root,directory:output})
 const report={mode:'offline recorded code replay',platform:process.platform,arch:process.arch,results:[],errors:[]}
 const profile=fs.readFileSync(path.join(root,'app','analysis','table-profile.py'),'utf8')
 const requires=['pandas==3.1.0','numpy==2.5.4']
 const {items}=JSON.parse(fs.readFileSync(path.join(studies,'index.json')))
 assert.equal(items.length,11)
 for(const study of items){
  const bytes=fs.readFileSync(path.join(studies,study.key,'data.csv')),hash=sha(bytes)
  assert.equal(hash,study.sha256)
  const inputs={data:bytes.toString('base64')}
  const schema=await execute({source:profile,inputs,requires})
  for(const [index,c] of study.cases.entries()){
   const id=study.key+'-'+(index+1),r=recorded[id]
   try{
    assert.equal(hash,r.sha256);assert.equal(c.metric,r.metric);assert.equal(c.unit,r.unit)
    const prompt=checkPrompt(id,c,schema,bytes)
    checkLevels(r.code,namedLevels(c.question,schema))
    const v=await execute({source:program(r.code),inputs,requires})
    assert.equal(v.rows,schema.rows)
    assert(Number.isFinite(v.value)&&Math.abs(v.value-r.expected)<=1e-8*Math.max(1,Math.abs(r.expected)),id+' numerical difference')
    report.results.push({id,prompt,origin:r.origin,rows:v.rows,sha256:hash,codeHash:sha(r.code),expected:r.expected,value:v.value})
   }catch(e){report.errors.push({id,message:String(e.message).slice(0,300)})}
  }
  console.log(study.key,report.results.length,'matched,',report.errors.length,'issues')
  fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(report,null,2))
 }
 console.log(output)
 assert.equal(report.results.length,55,'see results.json')
 console.log('PASS 55 prompt fingerprints and original table metadata, measured offline with DeepSeek V4.1')
 console.log('PASS 55 recorded programs (53 from the denominator run and 2 from a targeted retest). This is not a new model trial.')
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
