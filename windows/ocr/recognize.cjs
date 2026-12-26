'use strict';
// A single short-lived worker owns the engine and its in-memory filesystem.
// Images and model data are never sent to a service or cached on disk here.
const {parentPort,workerData}=require('node:worker_threads');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const manifest='b99f481de78772ac14db6e9027569373a9d2afe0d7a0e1186209b8da263cb9c2';
function checked(name,sha){
 const bytes=fs.readFileSync(path.join(__dirname,name));
 if(createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('OCR integrity');
 return bytes;
}
async function run({bytes,language}){
 const {files}=JSON.parse(checked('distribution.json',manifest));
 checked('tesseract-core-lstm.js',files['tesseract-core-lstm.js']);
 const noop=()=>{};
 const t=await require('./tesseract-core-lstm.js')({
  wasmBinary:checked('tesseract-core-lstm.wasm',files['tesseract-core-lstm.wasm']),
  print:noop,printErr:noop,TesseractProgress:noop
 });
 for(const lang of language.split('+')){
  const file=lang+'.traineddata';
  t.FS.writeFile('/'+file,gunzipSync(checked(file+'.gz',files[file+'.gz']),{maxOutputLength:32*1024*1024}));
 }
 t.FS.writeFile('/input',bytes);
 const api=new t.TessBaseAPI();
 try{
  if(api.Init(null,language,1)!==0)throw Error('init');
  api.SetPageSegMode(6);
  if(api.SetImageFile(1,0)!==0||api.Recognize(null)!==0)throw Error('decode');
  return {text:api.GetUTF8Text().trim(),confidence:api.MeanTextConf(),language};
 }finally{api.End()}
}
run(workerData).then(result=>parentPort.postMessage(result),error=>parentPort.postMessage({failed:true,integrity:error.message==='OCR integrity'}));
