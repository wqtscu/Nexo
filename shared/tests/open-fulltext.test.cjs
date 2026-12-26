'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {createHash}=require('node:crypto');
const {retrieve}=require('../../app/literature/open-fulltext.cjs');

const DOI='10.1000/test', PMC='PMC123', VERSION=PMC+'.2';
const pdf=Buffer.from('%PDF-1.4\nfixture');
const md5=createHash('md5').update(pdf).digest('hex');
const record={pmcid:PMC,version:2,doi:DOI,is_pmc_openaccess:true,license_code:'CC BY',
    pdf_url:'s3://pmc-oa-opendata/'+VERSION+'/'+VERSION+'.pdf?md5='+md5};
const lookup={records:[{doi:DOI,pmcid:PMC,versions:[{pmcid:VERSION,current:true}]}]};

async function fixture(t,{metadata=record,idLookup=lookup,body=pdf}={}){
    const folder=await fs.mkdtemp(path.join(__dirname,'../../build/oa-test-'));
    t.after(()=>fs.rm(folder,{recursive:true,force:true}));
    const calls=[];
    const fetchImpl=async(url,options)=>{
        const parsed=new URL(url);
        calls.push(parsed);
        assert.equal(options.redirect,'error');
        assert.equal(options.credentials,'omit');
        assert(!options.headers.Authorization);
        if(calls.length===1){
            assert.equal(parsed.hostname,'pmc.ncbi.nlm.nih.gov');
            assert.equal(parsed.searchParams.get('ids'),DOI);
            return Response.json(idLookup);
        }
        assert.equal(parsed.hostname,'pmc-oa-opendata.s3.amazonaws.com');
        if(calls.length===2){
            assert.equal(parsed.pathname,'/metadata/'+VERSION+'.json');
            return Response.json(metadata);
        }
        assert.equal(parsed.pathname,'/'+VERSION+'/'+VERSION+'.pdf');
        return new Response(body);
    };
    return {folder,fetchImpl,calls};
}

test('DOI mapping, licensed PMC version and PDF checksum are verified',async t=>{
    const f=await fixture(t);
    const result=await retrieve({doi:'https://doi.org/'+DOI,...f});
    assert.deepEqual(await fs.readFile(result.path),pdf);
    assert.equal(f.calls.length,3);
    assert.equal(result.provenance.version,VERSION);
    assert.equal(result.provenance.license,'CC BY');
    assert.deepEqual(await fs.readdir(f.folder),[path.basename(result.path)]);
});

test('wrong DOI, missing PDF, TDM only, and an arbitrary host never fetch a PDF',async t=>{
    for(const metadata of [{...record,doi:'10.1000/other'},{...record,pdf_url:null},
        {...record,is_pmc_openaccess:false,license_code:'TDM'},{...record,pdf_url:'https://127.0.0.1/private.pdf'}]){
        const f=await fixture(t,{metadata});
        await assert.rejects(retrieve({doi:DOI,...f}),/没有可下载/);
        assert.equal(f.calls.length,2);
        assert.deepEqual(await fs.readdir(f.folder),[]);
    }
    const f=await fixture(t,{idLookup:{records:[{doi:'10.1000/other',pmcid:PMC}]}});
    await assert.rejects(retrieve({doi:DOI,...f}),{code:'OPEN_PDF_UNAVAILABLE',message:/未找到/});
    assert.equal(f.calls.length,1);
});

test('a malformed lookup does not become a manual attachment decision',async t=>{
    const f=await fixture(t,{idLookup:{status:'error'}});
    await assert.rejects(retrieve({doi:DOI,...f}),error=>
        error.code!=='OPEN_PDF_UNAVAILABLE' && /无法核验/.test(error.message));
});

test('non-PDF and a corrupt checksum cannot leave a downloadable attachment',async t=>{
    for(const [body,error] of [[Buffer.from('<html>Login</html>'),/未返回 PDF/],[Buffer.from('%PDF-1.4\nwrong'),/校验值/]]){
        const f=await fixture(t,{body});
        await assert.rejects(retrieve({doi:DOI,...f}),error);
        assert.deepEqual(await fs.readdir(f.folder),[]);
    }
});

test('missing DOI, cancellation and offline switches block further requests',async t=>{
    const f=await fixture(t);
    await assert.rejects(retrieve({doi:'foo',...f}),/缺少/);
    const c=new AbortController();c.abort();
    await assert.rejects(retrieve({doi:DOI,signal:c.signal,...f}),{name:'AbortError'});
    assert.equal(f.calls.length,0);
    await assert.rejects(retrieve({doi:DOI,...f,checkNetwork:()=>{if(f.calls.length)throw Error('offline')}}),/offline/);
    assert.equal(f.calls.length,1);
    assert.deepEqual(await fs.readdir(f.folder),[]);
});
