'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),zlib=require('node:zlib');
const state=require('../../app/workspace/atomic-state.cjs'),{compactPNG}=require('../../app/figures/png-storage.cjs');
const reference=require('../../app/figures/reference-style.cjs');
const base=path.resolve(__dirname,'../../build/storage-tests');
async function fixture(t){await fs.mkdir(base,{recursive:true});const dir=await fs.mkdtemp(path.join(base,'state-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return path.join(dir,'sessions.json')}
test('auxiliary figure files stay plain JSON for scientific engines and unchanged readers',async t=>{
 const file=path.join(path.dirname(await fixture(t)),'interaction-v2.json');await state.writeState(file,'{"objects":[]}');
 assert.deepEqual(JSON.parse(await fs.readFile(file)),{objects:[]});assert.deepEqual((await state.readState(file)).value,{objects:[]});
});
test('legacy chats and their previous recovery snapshot migrate losslessly, without keeping plaintext duplicates',async t=>{
 const file=await fixture(t),current=JSON.stringify([{text:'中文科研记录'.repeat(20000)}]),previous=JSON.stringify([{text:'previous'}]);
 await fs.writeFile(file,current);await fs.writeFile(file+'.bak',previous);
 const result=await state.readState(file);assert.equal(result.recovered,false);assert.deepEqual(result.value,JSON.parse(current));
 assert.equal((await state.readDocument(file+'.bak')).bytes,previous);
 await assert.rejects(fs.stat(file),{code:'ENOENT'});await assert.rejects(fs.stat(file+'.bak'),{code:'ENOENT'});
 assert((await fs.stat(file+'.gz')).size<Buffer.byteLength(current)/10);
 await state.writeState(file,JSON.stringify([{text:'new'}]));assert.equal((await state.readDocument(file+'.bak')).bytes,current);
});
test('corrupt compressed state recovers the last verified backup and preserves damaged evidence',async t=>{
 const file=await fixture(t);await state.writeState(file,'[1]');await state.writeState(file,'[2]');await fs.writeFile(file+'.gz','broken gzip');
 const result=await state.readState(file);assert.equal(result.recovered,true);assert.deepEqual(result.value,[1]);assert((await fs.readdir(path.dirname(file))).some(x=>x.includes('.corrupt-')));
});
test('state corruption is never silently overwritten and purge can replace the recovery snapshot',async t=>{
 const file=await fixture(t);await fs.writeFile(file,'bad');await assert.rejects(state.writeState(file,'[]'),/损坏/);assert.equal(await fs.readFile(file,'utf8'),'bad');
 await fs.rm(file);await state.writeState(file,'[1]');await state.writeState(file,'[]');await state.syncBackup(file);assert.deepEqual((await state.readDocument(file+'.bak')).value,[]);
});
test('a failed migration cannot roll readable current chats back to an older backup',async t=>{
 const file=await fixture(t);await fs.writeFile(file,'[2]');await fs.writeFile(file+'.bak','[1]');await fs.mkdir(file+'.bak.gz');
 await assert.rejects(state.readState(file));assert.equal(await fs.readFile(file,'utf8'),'[2]');
});
function crc(bytes){let n=0xffffffff;for(const b of bytes){n^=b;for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1}return (n^0xffffffff)>>>0}
function chunk(kind,bytes){const b=Buffer.alloc(bytes.length+12);b.writeUInt32BE(bytes.length);b.write(kind,4);bytes.copy(b,8);b.writeUInt32BE(crc(b.subarray(4,-4)),b.length-4);return b}
test('PNG storage compression keeps exact pixel stream, dimensions, transparency and metadata',async()=>{
 const header=Buffer.alloc(13);header.writeUInt32BE(300,0);header.writeUInt32BE(200,4);header[8]=8;header[9]=6;
 const pixels=Buffer.alloc((300*4+1)*200,42);for(let y=0;y<200;y++)pixels[y*(300*4+1)]=0;
 const note=chunk('tEXt',Buffer.from('Comment\0Scientific reference')),input=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),note,chunk('IDAT',zlib.deflateSync(pixels,{level:0})),chunk('IEND',Buffer.alloc(0))]);
 const output=await compactPNG(input);assert(output.length<input.length/10);assert.deepEqual(reference.dimensions(output),reference.dimensions(input));assert(output.includes(note));
 const at=output.indexOf(Buffer.from('IDAT'));assert.deepEqual(zlib.inflateSync(output.subarray(at+4,at+4+output.readUInt32BE(at-4))),pixels);
 assert.deepEqual(await compactPNG(output),output);const jpg=Buffer.from('unchanged JPEG');assert.strictEqual(await compactPNG(jpg),jpg);
});
