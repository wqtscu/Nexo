'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {root, build} = require('./test-paths.cjs');
const core = process.env.NEXO_QA_CORE ? path.resolve(process.env.NEXO_QA_CORE) : root;
const {createStudio} = require(path.join(core,'shared/studio-core.cjs'));
const {createLiterature} = require(path.join(core,'app/literature/literature.cjs'));

test('desktop search finds an English physical page from a Chinese question after restart', async t => {
    const pack = path.join(core, 'work/retrieval/multilingual-e5-small/model.onnx');
    if (!await fs.stat(pack).catch(()=>null)) {
        assert(!process.env.NEXO_QA_CORE,'The packaged application must include the offline retrieval pack');
        return t.skip('prepare the offline multilingual retrieval pack');
    }
    await fs.mkdir(build, {recursive:true});
    const directory = await fs.mkdtemp(path.join(build, 'offline-multilingual-'));
    const original = path.join(directory, 'instrument.pdf');
    const content = ['The telescope captured faint galaxies in the night sky.',
        'Before recording diffraction patterns the powder in lot LAB-17 was heated to 825 degrees Celsius for ten hours. Another report used LAB-171.'];
    execFileSync(path.join(core, 'runtime/darwin-'+process.arch+'/python/bin/python3'), ['-B','-c',
        "import sys,json,runpy; from pathlib import Path; runpy.run_path(sys.argv[1])['make_pdf'](Path(sys.argv[2]),json.loads(sys.argv[3]),page_markers=False)",
        path.join(__dirname,'literature-fixtures.py'), original, JSON.stringify(content)]);
    const sha = createHash('sha256').update(await fs.readFile(original)).digest('hex');
    const options = {projectRoot:core,dataRoot:path.join(directory,'data'),emit:()=>{},openPath:()=>{},openExternal:()=>{}};
    let studio = createStudio(options);
    t.after(()=>studio.close());
    await studio.initialize();
    let h = studio.handlers;
    const {project} = await h.literatureProjectCreate({name:'离线检索验证'});
    const job = await h.literatureImport({projectId:project.id,paths:[original]});
    const query = {projectId:project.id,query:'粉末在测量前经过怎样的热处理？'};
    let result;
    const deadline = Date.now()+90000;
    do {
        result = await h.literatureSearch(query);
        if (result.semanticSearch) break;
        await delay(150);
    } while (Date.now()<deadline);
    assert.equal((await h.literatureJob({jobId:job.id})).completed,1);
    assert.equal(result.semanticSearch,true);
    assert.equal(result.items[0].page,2);
    assert.equal(result.items[0].sha256,sha);
    assert.deepEqual((await h.literatureSearch({...query,retrieval:'lexical'})).items,[]);
    for(const label of ['LAB-17','lab-171']) {
        const literal = await h.literatureSearch({...query,query:label});
        assert.equal(literal.items[0].page,2);
        assert.equal(literal.semanticSearch,false);
    }
    assert.deepEqual((await h.literatureSearch({...query,query:'LAB-1'})).items,[]);
    await studio.close();
    studio = createStudio(options);
    await studio.initialize();
    h = studio.handlers;
    const hit = (await h.literatureSearch(query)).items[0];
    assert.equal(hit.chunkId,result.items[0].chunkId);
    const source = await h.literatureSource({projectId:project.id,documentId:hit.documentId,
        page:hit.page,chunkId:hit.chunkId,indexRevision:hit.indexRevision,expectedSha256:sha});
    assert.equal(source.indexRevision,hit.indexRevision);
    assert.equal(source.document.sha256,sha);
    assert.match(source.pageText,/825 degrees Celsius/);
    const other = await h.literatureProjectCreate({name:'另一项目'});
    assert.deepEqual((await h.literatureSearch({...query,projectId:other.project.id})).items,[]);
});

test('busy semantic workers leave metadata available and cancel waiting queries', async t => {
    const directory = await fs.mkdtemp(path.join(build, 'semantic-queue-'));
    const worker = path.join(directory,'test-worker');
    await fs.writeFile(worker,`#!/usr/bin/env node
const fs = require('node:fs/promises'), path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
(async()=>{
    let input = '';
    for await (const block of process.stdin) input += block;
    const {method,args,root} = JSON.parse(input);
    if(method==='search'){
        await fs.writeFile(path.join(root,'started-'+args.query),'');
        while(!await fs.stat(path.join(root,'release-'+args.query)).catch(()=>null)) await delay(15);
    }
    process.stdout.write(JSON.stringify({ok:true,result:{method}}));
})().catch(()=>process.exit(1));
`,{mode:0o755});
    const library = path.join(directory,'catalog');
    const api = createLiterature({root:library,python:worker,backendDir:directory,embeddingHost:worker});
    t.after(()=>api.close());
    await api.ready;
    const search = (query,signal)=>api.search({query,retrieval:'hybrid'},signal);
    async function started(query){
        const deadline=Date.now()+10000;
        while(!await fs.stat(path.join(library,'started-'+query)).catch(()=>null)){
            if(Date.now()>deadline)throw Error('Worker failed to start: '+query);
            await delay(15);
        }
    }
    const first=search('one'), second=search('two');
    await Promise.all([started('one'),started('two')]);
    const abort=new AbortController();
    const waiting=search('three',abort.signal);
    const fourth=search('four');
    abort.abort();
    await assert.rejects(waiting,/取消/);
    assert.equal((await api.projects({})).method,'projects');
    await assert.rejects(fs.stat(path.join(library,'started-four')),{code:'ENOENT'});
    await fs.writeFile(path.join(library,'release-one'),'');
    await first;
    await started('four');
    await assert.rejects(fs.stat(path.join(library,'started-three')),{code:'ENOENT'});
    const fifth=search('five');
    const stopped=Promise.all([assert.rejects(second),assert.rejects(fourth),assert.rejects(fifth,/关闭/)]);
    await api.close();
    await stopped;
    await assert.rejects(fs.stat(path.join(library,'started-five')),{code:'ENOENT'});
});
