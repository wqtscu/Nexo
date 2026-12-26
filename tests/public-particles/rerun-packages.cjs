// Offline acceptance of the actual exported packages. No model or user profile.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const repo = path.resolve(__dirname, '../..');
const lab = path.join(repo, 'build/agent-lab-20261212');
const archive = path.join(repo, 'outputs/Agent实测-20261212');
const root = process.argv.includes('--candidate') ? path.join(lab, 'product.nosync') : repo;
const python = process.env.NEXO_WORKFLOW_PYTHON || path.join(fs.realpathSync(path.join(root, 'work/.venv')), 'bin/python3');
const scratch = path.join(lab, 'offline.nosync');
fs.mkdirSync(scratch,{recursive:true});
const run = fs.mkdtempSync(path.join(scratch, 'acceptance-'));
const child = name => {
    const dir = path.join(run, name);
    fs.mkdirSync(dir, {recursive:true});
    return dir;
};
Object.assign(process.env, {HOME:child('home'),TMPDIR:child('tmp'),XDG_CACHE_HOME:child('cache'),
    VOLTF_PYTHON:python,NEXO_WORKFLOW_PYTHON:python,PYTHONDONTWRITEBYTECODE:'1'});
global.fetch = async () => { throw Error('This check is strictly offline'); };
const {createStudio} = require(path.join(root,'shared/studio-core.cjs'));
const dataRoot=child('data');
fs.writeFileSync(path.join(dataRoot,'settings.json'), JSON.stringify({networkMode:'offline',preferences:{providerSharksEnabled:false}}));
const studio=createStudio({projectRoot:root,dataRoot,workflowData:child('workflows'),agentCatalog:child('catalog'),emit(){}});
const h=studio.handlers;
const cases=[
    ['b4ab2ea927',200,129],['04dbda93f9',100,67],['b5ba9813a4',20,141],
    ['8bf3782470',500,118],['dbbbce5020',500,81],['627acee9c4',50,74,true],['2cd773d930',50,46,true]
];
async function install(name,digest) {
    const file=path.join(archive,'工具',name+'.nexoagent');
    assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), digest);
    const {item}=await h.marketInspectFile({path:file});
    await h.marketInstall({ref:item.ref,path:file});
    return item.ref;
}
async function execute(ref, inputs, files) {
    const {id}=await h.marketStart({ref});
    const session=await h.marketRun({id, inputs, files});
    const message=session.messages.at(-1);
    assert(message.marketResult, message.text);
    const output=await h.marketReadResultExport({id,messageId:message.id});
    return {result:JSON.parse(Buffer.from(output.base64,'base64')).result, receipt:message.marketResult.receipt,
        workflow:message.marketResult.workflow.digest};
}
async function main(){
    await studio.initialize();
    const sizing=await install('电镜颗粒尺寸统计','97f910c4abbdc2bb4ff6c9c879f761d27e00be2298140a6ad2663d22b2f386f6');
    const pairing=await install('烧结温度关联筛选','776956532207c6ec5b527fa0c0f49f9bbddb0c3fa02051c212d9c94078033a78');
    const report=[];
    for(const [image,nm,px,independent] of cases){
        const cache=path.join(lab,independent?'blind.nosync':'particles.nosync');
        const file=path.join(cache,'images',image+'.png');
        const {result,receipt,workflow}=await execute(sizing,{nm_per_px:nm/px},{file});
        const prediction=path.join(run,image+'.json');
        fs.writeFileSync(prediction,JSON.stringify(result));
        const program=independent?['-c','from report import independent_sources; import score\nwith independent_sources(): raise SystemExit(score.main())']:['score.py'];
        const score=JSON.parse(execFileSync(python,[...program,'--data',cache,'--image',image,'--prediction',prediction],{cwd:__dirname}));
        assert.equal(score.passed,true);
        report.push({image,receipt,workflow,score});
        console.log(image,score.prediction.count,score.instance_f1.toFixed(3));
    }
    assert.equal(new Set(report.map(r=>r.workflow)).size,1);
    const csv=name=>path.join(archive,'输入样例',name+'.csv');
    const paired=await execute(pairing, {retention_threshold:80,target_current:1000},
        {rate_file:csv('rate'),cycling_file:csv('cycling')});
    const {winner_temperature_C,second_temperature_C,capacity_gap_mAh_g}=paired.result;
    assert.deepEqual([winner_temperature_C,second_temperature_C,capacity_gap_mAh_g],[850,950,28]);
    assert.equal(new Set([...report,paired].map(r=>r.receipt)).size,8);
    fs.writeFileSync(path.join(run,'offline.json'),JSON.stringify({images:report,paired},null,2));
    console.log('8/8 offline reruns passed',run);
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>studio.close());
