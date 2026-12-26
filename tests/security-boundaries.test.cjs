'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {privateName,redact,workerEnvironment}=require('../app/runtime/secrets.cjs');
const {resolveFile,readText,searchFiles}=require('../app/agent/agent-files.cjs');
test('API key filenames are blocked while research data names remain available',()=>{
 for(const name of ['api_key.txt','api-key.rtf','openai_key.csv','deepseek-token.txt','my_api_key.txt','.env','model-keys.json','id_rsa'])assert(privateName(name),name);
 for(const name of ['capacity.csv','key-results.csv','tokenization_results.txt','anode.csv'])assert(!privateName(name),name);
});
test('model-bound text and errors redact secrets without destroying structured JSON',()=>{
 const key='sk-'+ 'x'.repeat(40),input={text:`api_key=${key}\nMeasured capacity: 180.5 mAh/g`,secret:'-----BEGIN PRIVATE KEY-----\nunfinished'};
 const encoded=JSON.stringify(input,(_key,value)=>typeof value==='string'?redact(value):value),out=JSON.parse(encoded);
 assert(!encoded.includes(key));assert(out.text.includes('180.5 mAh/g'));assert(out.secret.includes('REDACTED'));assert(!redact('Bearer '+ 'x'.repeat(30)).includes('x'.repeat(30)));
});
test('local workers do not inherit credentials or Python injection variables',()=>{
 const env=workerEnvironment({HOME:'/home/test',PATH:'/bin',OPENAI_API_KEY:'secret',DEEPSEEK_API_KEY:'secret',PYTHONPATH:'/malicious',DYLD_INSERT_LIBRARIES:'/malicious'});
 assert.equal(env.HOME,'/home/test');for(const key of ['OPENAI_API_KEY','DEEPSEEK_API_KEY','PYTHONPATH','DYLD_INSERT_LIBRARIES'])assert(!Object.hasOwn(env,key));
});
test('a harmless-looking symlink cannot reveal a protected credential file',async t=>{
 await fs.mkdir(path.join(__dirname,'../build'),{recursive:true});
 const folder=await fs.mkdtemp(path.join(__dirname,'../build/secrets-'));t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 await fs.writeFile(path.join(folder,'api_key.txt'),'sk-'+ 'x'.repeat(40));await fs.symlink(path.join(folder,'api_key.txt'),path.join(folder,'measurements.txt'));
 await fs.writeFile(path.join(folder,'notes.txt'),'capacity: 10\nBearer '+ 'z'.repeat(25));
 const roots=[{id:'r',path:folder}];await assert.rejects(resolveFile(roots,'r','measurements.txt'),/范围/);
 assert.deepEqual((await searchFiles(roots,{})).files.map(f=>f.name),['notes.txt']);
 const result=await readText(roots,{rootId:'r',path:'notes.txt'});assert(result.text.includes('capacity: 10'));assert(!result.text.includes('z'.repeat(25)));
});

test("institution identity files are excluded from agent file access",()=>{ for(const name of ["user_inf.rtf","user_info.txt","institution-credentials.json"]) assert(privateName(name),name); });
