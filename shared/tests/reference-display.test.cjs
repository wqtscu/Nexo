const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises');
const {referenceFilename}=require('../../app/workspace/reference-display.cjs');
test('display filenames preserve extensions, Unicode and middots; paths are never labels',()=>{
 for(const name of ['公开数据_第三批_重复实验_汇总.csv','sample · run 3.v2.xlsx','specimen.XYE'])assert.equal(referenceFilename({sourceFilename:name,title:'Different metadata title'}),name);
 assert.equal(referenceFilename({sourceFilename:'C:\\Users\\researcher\\data\\sample.csv'}),'sample.csv');
 assert.equal(referenceFilename({sourceFilename:'/private/data/sample.csv'}),'sample.csv');
 assert.equal(referenceFilename({title:'electrodes.xlsx · Sheet2'}),'electrodes.xlsx');
 assert.equal(referenceFilename({title:'UCI Iris'}),'UCI Iris');
});
test('original imported filename survives persistence independently of the metadata title',async t=>{
 const {createStudio}=require('../studio-core.cjs'),root=path.resolve(__dirname,'../..'),dataRoot=path.join(root,'build/v'+require('../../package.json').version+'/reference-'+Date.now());
 await fs.mkdir(dataRoot,{recursive:true});const name='公开样例 · repeated_measurements_batch_03.csv',file=path.join(dataRoot,name);
 await fs.copyFile(path.join(root,'resources/research/iris.csv'),file);await fs.copyFile(path.join(root,'resources/research/iris.metadata.json'),file.replace(/\.csv$/,'.metadata.json'));
 const options={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true,filePaths:[]}),openPath:async()=>true,openExternal:async()=>true};
 let studio=createStudio(options);t.after(()=>studio.close());await studio.initialize();const s=await studio.handlers.createSession();await studio.handlers.importPaths({id:s.id,paths:[file]});let refs=await studio.handlers.referenceIndex({id:s.id});assert.equal(refs[0].filename,name);assert.notEqual(refs[0].title,name);await studio.close();studio=createStudio(options);await studio.initialize();refs=await studio.handlers.referenceIndex({id:s.id});assert.equal(refs[0].filename,name);assert(!refs[0].filename.includes(dataRoot));
});
