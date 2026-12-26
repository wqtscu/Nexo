const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {recoverEntries,managed,sha256File,copyDataset}=require('../app/data/storage.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'voltfigure-storage-')),resources=path.join(root,'samples');await fs.mkdir(resources);await fs.mkdir(path.join(root,'datasets'));await fs.mkdir(path.join(root,'projects'));const data=Buffer.from('cycle,capacity\n1,10\n'),meta=Buffer.from('{"active_mass_g":null,"rate_reference_A":null}');await fs.writeFile(path.join(resources,'faraday_rate_curves.csv'),data);await fs.writeFile(path.join(resources,'faraday_rate_curves.metadata.json'),meta);t.after(()=>fs.rm(root,{recursive:true,force:true}));return {root,resources,data,meta}}
test('Startup recovers legacy samples by both hashes without touching external paths', async t => {
    const x = await fixture(t);
    const external = '/Users/example/Desktop/protected/data.csv';
    const opens = t.mock.method(fs, 'open');
    const entry = {id:'d1', path:external, metadata:external+'.metadata.json',
        cached:{path:external, sha256:sha(x.data), metadata_sha256:sha(x.meta)}};
    const session = {datasetId:'d1', datasetPath:external, datasetEntries:[entry], versions:[], messages:[]};
    const result = await recoverEntries([session], x.root, x.resources);
    assert.equal(result.migrated, 1);
    assert(managed(entry, x.root));
    assert.equal(session.datasetPath, entry.path);
    assert.equal(sha(await fs.readFile(entry.path)), sha(x.data));
    assert.equal(entry.cached.path, entry.path);
    const opened = opens.mock.calls.map(call => call.arguments[0]);
    assert(opened.includes(path.join(x.resources, 'faraday_rate_curves.csv')));
    assert(!opened.includes(external) && !opened.includes(external+'.metadata.json'));
});

test('File checksums include partial blocks and independent copies retain the input bytes', async t => {
    const {root,resources} = await fixture(t);
    const source = path.join(resources, 'large.csv');
    const metadata = path.join(resources, 'faraday_rate_curves.metadata.json');
    const bytes = crypto.randomBytes(1024*1024+37);
    await fs.writeFile(source, bytes);
    const expected = sha(bytes);
    assert.equal(await sha256File(source), expected);
    await assert.rejects(sha256File(source, AbortSignal.abort()), {name:'AbortError'});
    await assert.rejects(copyDataset(source, path.join(root, 'missing'), root), {code:'ENOENT'});
    assert.deepEqual(await fs.readdir(path.join(root, 'datasets')), []);
    const copied = await copyDataset(source, metadata, root);
    assert.equal(await sha256File(copied.path), expected);
    await fs.writeFile(copied.path, '');
    assert.equal(await sha256File(copied.path), sha(Buffer.alloc(0)));
    assert.equal(await sha256File(source), expected);
});
test('Same name with an unverified metadata hash is never guessed or reopened',async t=>{const x=await fixture(t),e={id:'unknown',path:'/Users/example/Desktop/faraday_rate_curves.csv',metadata:'/Users/example/Desktop/faraday_rate_curves.metadata.json',cached:{sha256:sha(x.data),metadata_sha256:'wrong'}};const s={datasetId:'unknown',datasetEntries:[e],versions:[],artifact:{id:'retain-visible-figure'}};const r=await recoverEntries([s],x.root,x.resources);assert.equal(r.unavailable,1);assert(e.unavailable);assert.equal(s.artifact.id,'retain-visible-figure');assert(!managed(e,x.root))});
test('A matching private version snapshot can recover independent imported data',async t=>{const x=await fixture(t),out=path.join(x.root,'projects/session/version');await fs.mkdir(out,{recursive:true});const data=Buffer.from('cycle,capacity\n1,20\n'),meta=Buffer.from('{"active_mass_g":0.005,"active_mass_source":"weighed"}');await fs.writeFile(path.join(out,'input.csv'),data);await fs.writeFile(path.join(out,'metadata.json'),meta);const e={id:'other',path:'/Users/example/Documents/experiment.csv',metadata:'/Users/example/Documents/experiment.json'};const s={datasetId:'other',datasetEntries:[e],versions:[{out,datasetId:'other',project:{input_sha256:sha(data),metadata_sha256:sha(meta)}}]};const r=await recoverEntries([s],x.root,x.resources);assert.equal(r.migrated,1);assert.equal(sha(await fs.readFile(e.metadata)),sha(meta));assert(managed(e,x.root))});
test('Recovery also migrates trash and deduplicates the same verified snapshot',async t=>{const x=await fixture(t);const make=id=>({datasetId:id,datasetEntries:[{id,path:'/protected/a.csv',metadata:'/protected/a.json',cached:{sha256:sha(x.data),metadata_sha256:sha(x.meta)}}]});const active=make('a'),trash=make('b');const r=await recoverEntries([active,trash],x.root,x.resources);assert.equal(r.migrated,2);assert.equal(active.datasetEntries[0].path,trash.datasetEntries[0].path);assert(managed(trash.datasetEntries[0],x.root))});
