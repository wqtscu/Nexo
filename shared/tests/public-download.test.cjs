'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {download,safeURL,publicAddress,pinnedAddress}=require('../../app/literature/public-download.cjs');
const {locations,retrieve,pdfFromLanding}=require('../../app/literature/open-access.cjs');
const fs=require('node:fs/promises'),path=require('node:path');
const DOI='10.1234/test',url='https://repository.example.org/paper.pdf';
const address={address:'93.184.216.34',family:4};
test('reject private IPv4, IPv6, alternate IP spellings, credentials and non-HTTPS locations',()=>{
 for(const value of ['127.0.0.1','10.0.0.1','172.31.2.1','192.168.1.1','100.64.0.1','169.254.169.254','198.18.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2002:7f00:1::1','2001:db8::1','2001:0000:4136:e378::1','3fff:0000::1'])assert.equal(publicAddress(value),false,value);
 for(const value of ['http://example.org/a','https://127.1/a','https://0x7f000001/a','https://[::ffff:127.0.0.1]/a','https://user:pass@example.org/a','https://example.org:8000/a','https://localhost/a','file:///etc/passwd'])assert.throws(()=>safeURL(value));
 assert.equal(publicAddress(address.address),true);assert.equal(publicAddress('2606:4700::1111'),true);
});
test('cancellation interrupts a stalled DNS lookup without opening a socket',async()=>{
 const controller=new AbortController();let opened=false;
 const pending=download(url,{signal:controller.signal,lookup:()=>new Promise(()=>{}),open:async()=>{opened=true}});
 controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(opened,false);
});
test('landing pages require the exact DOI before following a public PDF link',()=>{
 const html='<meta name="citation_doi" content="10.1234/test"><meta content="/paper.pdf?a=1&amp;b=2" name="citation_pdf_url">';
 assert.equal(pdfFromLanding(html,url,DOI),'https://repository.example.org/paper.pdf?a=1&b=2');
 assert.throws(()=>pdfFromLanding(html,url,'10.1234/wrong'),/DOI/);
 assert.throws(()=>pdfFromLanding(html.replace('/paper.pdf?a=1&amp;b=2','https://127.1/private'),url,DOI),/公共 HTTPS/);
 assert.throws(()=>pdfFromLanding('<meta name="citation_doi" content="10.1234/test">',url,DOI),/没有直接 PDF/);
});
test('mixed public/private DNS answers are rejected before any connection',async()=>{
 await assert.rejects(pinnedAddress(new URL(url),async()=>[address,{address:'10.0.0.2',family:4}]),/已阻止/);
 let opened=false;
 await assert.rejects(download(url,{lookup:async()=>[{address:'127.0.0.1',family:4}],open:async()=>{opened=true}}),/已阻止/);
 assert.equal(opened,false);
});
test('every redirect is revalidated and connected to the validated address',async()=>{
 const seen=[];
 await assert.rejects(download(url,{lookup:async()=>[address],open:async(target,pinned,options)=>{seen.push(target.href);assert.deepEqual(pinned,address);assert(options.signal);return new Response('',{status:302,headers:{location:'https://127.0.0.1/private'}})}}),/公共 HTTPS/);
 assert.equal(seen.length,1);
 let count=0;
 await assert.rejects(download(url,{lookup:async host=>host==='second.example.org'?[{address:'10.1.1.1',family:4}]:[address],open:async()=>{count++;return new Response('',{status:302,headers:{location:'https://second.example.org/file'}})}}),/已阻止/);
 assert.equal(count,1);
});
test('non-PDF, oversized responses, cancellation and bounded redirects fail closed',async()=>{
 const options={lookup:async()=>[address]};
 await assert.rejects(download(url,{...options,open:async()=>new Response('<html>login</html>')}),/网页/);
 await assert.rejects(download(url,{...options,limit:10,open:async()=>new Response('%PDF-1.4\n'+'.'.repeat(20))}),/限制/);
 await assert.rejects(download(url,{...options,open:async()=>new Response('',{status:302,headers:{location:url}})}),/重定向/);
 const controller=new AbortController();controller.abort();await assert.rejects(download(url,{...options,signal:controller.signal}),{name:'AbortError'});
});
test('only exact DOI records with an explicit open license become candidates',async()=>{
 const options={signal:new AbortController().signal,checkNetwork:()=>{},fetchImpl:async input=>String(input).includes('openalex')?Response.json({doi:'https://doi.org/'+DOI,best_oa_location:{is_oa:true,license:'cc-by',pdf_url:url,version:'acceptedVersion'},locations:[{is_oa:true,license:null,pdf_url:'https://unknown.example.org/x'},{is_oa:false,license:'cc-by',pdf_url:'https://closed.example.org/x'}]}):Response.json({message:{DOI,link:[{URL:'https://publisher.example.org/x','content-type':'application/pdf'}]}})};
 const result=await locations(DOI,options);assert.equal(result.items.length,1);assert.equal(result.items[0].version,'acceptedVersion');
 const wrong=await locations('10.1234/wrong',options);assert.equal(wrong.items.length,0);assert.equal(wrong.errors.length,2);
});
test('non-PMC PDF retains provenance and network failure is not labelled unavailable',async t=>{
 const folder=await fs.mkdtemp(path.join(__dirname,'../../build/open-access-'));t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const options={doi:DOI,folder,pmcRetrieve:async()=>{throw Object.assign(Error('No PMC record'),{code:'OPEN_PDF_UNAVAILABLE'})},fetchImpl:async input=>String(input).includes('openalex')?Response.json({doi:DOI,best_oa_location:{is_oa:true,license:'cc-by',pdf_url:url}}):new Response('',{status:404}),downloadImpl:async()=>({bytes:Buffer.from('%PDF-1.7 synthetic'),url})};
 const result=await retrieve(options);assert.equal(result.provenance.provider,'OpenAlex');assert.equal(result.provenance.doi,DOI);assert((await fs.stat(result.path)).size>0);
 await assert.rejects(retrieve({...options,fetchImpl:async()=>new Response('',{status:401})}),error=>!error.code&&/重试/.test(error.message));
});
