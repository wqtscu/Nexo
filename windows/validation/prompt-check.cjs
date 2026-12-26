'use strict';
// Check the exact text used for the documented token measurement, offline.
// No API key, model call, tokenizer download or past answer is needed.
const assert=require('node:assert/strict'),{createHash}=require('node:crypto')
const {tableRequest}=require('../../app/analysis/table-solver.cjs')
const {prepareRequest}=require('../../app/models/providers.cjs')
const {redact}=require('../../app/runtime/secrets.cjs')
const dictionaries=require('../../app/analysis/table-dictionaries.json')
const baseline=require('./prompt-cost.json')
const sha=content=>createHash('sha256').update(content).digest('hex')
function checkPrompt(id,c,schema,bytes){
 const dictionary=(dictionaries[sha(bytes)]||dictionaries[sha(bytes.toString('utf8').replace(/\r\n/g,'\n'))])?.dictionary
 const {messages}=tableRequest({profile:schema,dictionary,question:c.question,unit:c.unit})
 const input=JSON.parse(messages[1].content)
 assert.equal(input.question,c.question)
 assert.equal(input.unit,c.unit)
 assert.equal(input.dictionary,dictionary)
 assert.equal(input.profile.rows,schema.rows)
 assert.deepEqual(input.profile.fields,['name','dtype','missing','distinct','sample'])
 assert.deepEqual(input.profile.columns,Object.entries(schema.columns).map(([name,f])=>[name,f.dtype,f.missing,f.distinct,f.sample]))
 const req=prepareRequest({provider:'deepseek',language:'zh-Hans',apiKey:'offline'},'deepseek-flash',{messages,response_format:{type:'json_object'}})
 const text=JSON.stringify(req.body.messages,(_key,v)=>typeof v==='string'?redact(v):v)
 const {before,after,digest}=baseline.cases[id]
 assert.equal(sha(text),digest,id+' prompt changed. Re-measure tokens on the same input.')
 assert.ok(after>0&&before>after)
 return {before,after}
}
module.exports={checkPrompt}
