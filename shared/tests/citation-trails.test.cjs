'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {createLiterature} = require('../../app/literature/literature.cjs');
const {installCitationTrails} = require('../../app/literature/citation-trails.cjs');
const {root,build} = require('./test-paths.cjs');

async function settled(library, jobId) {
    for (let n=0;n<150;n++) {
        const job=await library.job({jobId});
        if (!['queued','running','cancelling'].includes(job.status)) {
            assert.equal(job.status,'completed',JSON.stringify(job.items));
            assert.equal(job.failed,0);
            return job;
        }
        await delay(20);
    }
    throw Error('Citation fixture import did not finish');
}

test('reference trail merges verified local pages and public DOI links, reopens offline and saves without duplicates',async()=>{
    const data = await fs.mkdtemp(path.join(build,'citation-trail-'));
    const python = path.join(root,'work/.venv/bin/python');
    const library = createLiterature({root:data,python,backendDir:path.join(root,'backend')});
    const pdf = path.join(data,'seed.pdf'), revised = path.join(data,'revised.pdf');
    const seedDOI='10.1234/center', textDOI='10.1234/from-page', onlyDOI='10.1234/public', knownDOI='10.1234/already-here';
    const py = [
        'import runpy,sys',
        'make_pdf=runpy.run_path(sys.argv[1])["make_pdf"]',
        'front="Synthetic center paper. DOI: 10.1234/center\\nMethods\\nSynthetic unmeasured example."',
        'make_pdf(sys.argv[2],[front,"References\\n10.1234/from-page\\n10.1234/already-here"],"Synthetic center paper")',
        'make_pdf(sys.argv[3],[front,"References\\n10.1234/updated"],"Synthetic center paper")'
    ].join('\n');
    const handlers={};
    let online=true, wrong=false, calls=0, titleCalls=0;
    const mock=async (value,options)=>{
        const url=new URL(value);
        assert.equal(url.origin,'https://api.crossref.org');
        assert.equal(options.credentials,'omit');
        assert.equal(options.redirect,'error');
        if (url.pathname==='/works') {
            assert.equal(url.searchParams.get('filter'),'doi:'+onlyDOI);
            assert.equal(url.searchParams.get('select'),'DOI,title');
            titleCalls++;
            return Response.json({status:'ok',message:{items:[
                {DOI:onlyDOI,title:['Public reference']},{DOI:'10.1234/not-requested',title:['Ignore this']}
            ]}});
        }
        assert.equal(url.pathname,'/works/'+encodeURIComponent(seedDOI));
        calls++;
        return Response.json({status:'ok',message:{DOI:wrong ? onlyDOI : seedDOI,reference:[
            {DOI:'10.1234/FROM-PAGE','article-title':'Measured &amp; methods'},
            {DOI:onlyDOI},{DOI:onlyDOI},
            {DOI:seedDOI},{DOI:'https://example.invalid/not-a-doi'}
        ]}});
    };
    const install=target=>installCitationTrails({handlers:target,root:data,library:async()=>library,online:()=>online,fetchImpl:mock});
    const active=install(handlers);
    let restarted;
    try {
        execFileSync(python,['-B','-c',py,path.join(__dirname,'literature-fixtures.py'),pdf,revised],{cwd:root});
        const {project:{id:projectId}}=await library.projectCreate({name:'Synthetic citation trail'});
        const {project:{id:other}}=await library.projectCreate({name:'Foreign synthetic collection'});
        const metadata={doi:seedDOI,title:'Synthetic center paper'};
        const initial=await library.importSources({projectId,candidates:[
            {path:pdf,sourceKey:'seed',metadata},
            {sourceKey:'catalog',sourceType:'ris',metadata:{doi:knownDOI,title:'Existing local title'}}
        ]});
        const job=await settled(library,initial.jobId);
        const documentId=job.items[0].documentId;
        const scope={projectId,documentId};
        const local=await handlers.literatureReferenceTrail(scope);
        assert.equal(calls,0);
        assert.equal(local.localCount,2);
        assert(local.indexRevision);
        assert.equal(local.references.find(row=>row.doi===textDOI).page,2);
        assert.equal(local.references.find(row=>row.doi===knownDOI).title,'Existing local title');
        await assert.rejects(handlers.literatureReferenceTrail({projectId:other,documentId,queryPublic:true}),/当前文献集合/);
        const [publicTrail,duplicate]=await Promise.all([1,2].map(()=>handlers.literatureReferenceTrail({...scope,queryPublic:true})));
        assert.equal(calls,1);
        assert.equal(titleCalls,1);
        assert.deepEqual(publicTrail,duplicate);
        assert.equal(publicTrail.crossrefCount,2);
        assert.equal(publicTrail.references.length,3);
        assert.deepEqual(publicTrail.references.find(row=>row.doi===textDOI),{
            doi:textDOI,page:2,title:'Measured & methods',crossref:true,url:'https://doi.org/'+textDOI
        });
        wrong=true;
        const mismatched=await handlers.literatureReferenceTrail({...scope,queryPublic:true});
        assert.match(mismatched.issue,/不一致/);
        assert.equal(mismatched.retrievedAt,publicTrail.retrievedAt);
        assert.deepEqual(mismatched.references,publicTrail.references);
        await active.close();
        online=false;
        const offline={};
        restarted=install(offline);
        const cached=await offline.literatureReferenceTrail({...scope,queryPublic:true});
        assert.deepEqual(cached.references,publicTrail.references);
        assert.match(cached.issue,/离线/);
        assert.equal(calls,2);
        assert.equal(titleCalls,1);
        await assert.rejects(offline.literatureSaveReference({...scope,doi:'10.1234/invented'}),/刷新后选择/);
        const [savedA,savedB]=await Promise.all([1,2].map(()=>offline.literatureSaveReference({...scope,doi:onlyDOI})));
        await Promise.all([savedA,savedB].filter(result=>result.jobId).map(result=>settled(library,result.jobId)));
        const present=(await library.documents({projectId})).items.filter(x=>x.doi===onlyDOI);
        assert.equal(present.length,1);
        assert.equal(present[0].title,'Public reference');
        assert.equal(present[0].status,'metadata_only');
        assert.equal((await offline.literatureSaveReference({...scope,doi:onlyDOI})).documentId,present[0].id);
        const replacement=await library.attachPDF({...scope,path:revised,replace:true});
        await settled(library,replacement.jobId);
        const latest=await offline.literatureReferenceTrail(scope);
        assert.notEqual(latest.indexRevision,local.indexRevision);
        assert(latest.references.some(row=>row.doi==='10.1234/updated' && row.page===2));
        const originalPage=await library.source({...scope,page:2,indexRevision:local.indexRevision});
        assert.match(originalPage.pageText,/from-page/);
        assert.notEqual(originalPage.document.sha256,(await library.source({...scope,page:2})).document.sha256);
    } finally {
        await Promise.all([active.close(),restarted?.close()]);
        await library.close();
        await fs.rm(data,{recursive:true,force:true});
    }
});
