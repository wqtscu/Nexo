'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {create}=require('../../app/runtime/windows-accounts.cjs');
test('saves and restores across a protected binary boundary and refuses failed decryption',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'account-storage-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const name=path.join(temp,'accounts.json')
 const transform=(op,bytes)=>Buffer.from(bytes).reverse();
 const data={schema:1,hostID:'urn:uuid:12345678-1234-1234-1234-123456789000',activeID:'account',accounts:[{label:'样例'}]}
 const vault=create(name,transform);vault.save(data)
 assert.deepEqual(fs.readdirSync(temp),['accounts.json.dpapi'])
 assert.equal(fs.readFileSync(name+'.dpapi').includes('activeID'),false)
 assert.deepEqual(create(name,transform).get(),data)
 const failed=create(name,()=>{throw Error('failed')})
 assert(failed.issue);assert.throws(()=>failed.save(data))
 assert.deepEqual(create(name,transform).get(),data)
})
