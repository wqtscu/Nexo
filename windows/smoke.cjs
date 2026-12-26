'use strict';
// JSON-lines integration test for the Windows bridge. The numerical reference
// values come from the independent calculations in the 11 dataset preparers.
const EXPECTED = {
  "astronomy": {
    "sha256": "ecfbd95c0019bc38c3e93a92b1d0100a6a3ba0894f2bc6184a725d09ecaf8491",
    "results": {
      "高红移通过筛选的光变曲线": 17,
      "红移分组的 x1 中位数差": 0.12884,
      "校准样本平均残差": -0.018471428571428847,
      "哈勃流样本中位光度距离": 157.82652703748744,
      "重复编号的星等极差中位数": 0.05650000000000155
    }
  },
  "civil": {
    "sha256": "2e3f9d800e579c114610ff1fac36ac777c396887a512ab7930a6c20da7944bb1",
    "results": {
      "双条件合格数": 19,
      "大扩展度候选编号": 33.0,
      "零坍落度组强度": 41.54,
      "水胶比与强度": -0.7502999334267366,
      "非支配配合比数": 4
    }
  },
  "climatology": {
    "sha256": "34f890c4d169d999cee5ed23d20442481d6b865849442626c8354e5e5e4696d1",
    "results": {
      "观测不确定性降幅": 53.643410852713174,
      "不确定性突变年": 1888,
      "年均温度线性趋势": 0.19149321266968328,
      "十年均值首次达标年": 2005,
      "同时满足两个条件的年份": 5
    }
  },
  "economics": {
    "sha256": "7e9eb8c7c753c3c649f4c6e867034f082c9016ab1bd5360543feb66d9b566b12",
    "results": {
      "中国实际人均 GDP 年复合增速": 6.146017252997993,
      "德国相对美国的每工时产出": 93.42037318318737,
      "劳动报酬占比变化中位数": -0.04235506057739258,
      "2009 年实际 GDP 收缩面": 49.18032786885246,
      "人力资本与年工时的秩相关": -0.492746059910239
    }
  },
  "education": {
    "sha256": "7ec3823636c59b55438c4b9e0e2618838fe5eb0e325bc1064f9df464c8e1f21c",
    "results": {
      "阅读成绩性别差中位数": 26.449090000000012,
      "固定经济体数学分数变化": -1.7990329411764625,
      "阅读成绩逆方差加权均值": 524.615449212923,
      "数学与科学成绩相关系数": 0.9418369824248666,
      "异口径并存组的平均绝对差": 53.695065
    }
  },
  "food": {
    "sha256": "ff63fd50eecd219384c0d42f2c6792f7cd6c093610688c4878227b0f208bd020",
    "results": {
      "高分比例差": 8.070504457282535,
      "红酒酒精度差": 1.9000000000000004,
      "白酒残糖 P90": 14.0,
      "残糖与密度相关性": 0.8389664549045834,
      "评分冲突特征组合": 0
    }
  },
  "geophysics": {
    "sha256": "669f27bf0f6e5556db3449c876cf08a5ebd69f90832c7bea7611eef4567e9b60",
    "results": {
      "整分钟编码候选占比": 26.08695652173913,
      "长短喷发后间隔均值差": 25.611419508326733,
      "时长与后续间隔相关系数": 0.8884868645392417,
      "二阶长喷发概率差": -27.020311149524634,
      "末段间隔预测 MAE": 5.797979797979798
    }
  },
  "linguistics": {
    "sha256": "b99b588ad44afc6996e48dccd288638d11ba90960763cf0d0b0613917a5472f3",
    "results": {
      "数词与指示词同侧率": 75.8745476477684,
      "不定冠词使用率组间差": 23.30778735056435,
      "双数存在而复数缺失的反例": 12,
      "句末与句首互斥组之比": 3.3163841807909606,
      "非洲语系等权声调标问比例": 7.924775381850853
    }
  },
  "materials": {
    "sha256": "33e4f3f584ff8055ab69e0c9a0f429a14511667aa688f56728ad73144ada1f4d",
    "results": {
      "多元素与少元素组差": 51.07,
      "高温组铜氧共现率": 99.72165991902834,
      "含铁无铜 Tc 上分位": 46.219999999999985,
      "同式跨记录大温差": 252,
      "改用化学式等权的差值": -1.083904780378866
    }
  },
  "power": {
    "sha256": "926dc88b3186b90916cfc7c1353d9294e5bfc22671a258cc1b852142954ce773",
    "results": {
      "高温低端净输出": 426.088,
      "气温回归斜率": -2.171319958517793,
      "限定温度的气压组差": 2.1693405493632554,
      "控制温度的偏相关": -0.4075177466317191,
      "待复核偏差点": 564
    }
  },
  "transport": {
    "sha256": "537e98e2c8b8f53e3094d953f847788b1dc224764a4a1e538b3e1ec4e30dac8a",
    "results": {
      "日均租车量同比": 64.42531838260952,
      "临时用户份额差": 18.434718974014622,
      "恶劣天气骑行缺口": 6005.5,
      "七日滚动峰值": 7988.0,
      "同星期骤降天数": 32
    }
  }
};

const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const {parseArgs} = require('node:util');

const {values:args} = parseArgs({options:{root:{type:'string'},scratch:{type:'string'}}});
const root = path.resolve(args.root || path.join(__dirname, '..'));
const base = path.resolve(args.scratch || (process.platform === 'win32' ? os.tmpdir() : path.join(root,'build','smoke')));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function testEnvironment(scratch) {
    const env = {};
    for (const name of ['SYSTEMROOT','WINDIR','SYSTEMDRIVE','COMSPEC','LANG','LC_ALL']) {
        if (process.env[name]) env[name]=process.env[name];
    }
    const windows = process.platform === 'win32';
    const python = windows ? path.join(root,'runtime','python','python.exe')
        : path.join(root,'runtime','darwin-' + process.arch,'python','bin','python3');
    const dirs = {
        HOME:'home', USERPROFILE:'home', LOCALAPPDATA:'local', APPDATA:'roaming',
        VOLTF_NATIVE_DATA:'native', NEXO_WORKFLOW_DATA:'workflows', TMPDIR:'tmp', TMP:'tmp', TEMP:'tmp',
        XDG_CACHE_HOME:'cache', XDG_CONFIG_HOME:'config'
    };
    for (const [key, name] of Object.entries(dirs)) {
        env[key]=path.join(scratch,name);
        await fs.mkdir(env[key],{recursive:true,mode:0o700});
    }
    await fs.access(python);
    env.PATH = windows ? [path.dirname(python),path.join(env.SYSTEMROOT,'System32'),env.SYSTEMROOT].join(';') : '/usr/bin:/bin';
    Object.assign(env,{VOLTF_PYTHON:python,VOLTF_NODE:process.execPath,NEXO_WORKFLOW_PYTHON:python,
        PYTHONDONTWRITEBYTECODE:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'});
    return env;
}

function bridge(env) {
    const child = spawn(process.execPath,[path.join(root,'windows','server.cjs')],{
        env,cwd:root,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']
    });
    const pending = new Map();
    let counter = 0, failure, diagnostic='';
    function fail(error) {
        failure ??= error;
        for (const task of pending.values()) task.reject(failure);
        pending.clear();
    }
    child.on('error',fail);
    child.stdin.on('error',fail);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',text=>{diagnostic=(diagnostic+text).slice(-1200);});
    const exited = new Promise(resolve=>child.once('close',(code,signal)=>{
        if (pending.size || code!==0) fail(Error('Bridge closed '+(signal||code)+' '+diagnostic));
        resolve();
    }));
    const lines = readline.createInterface({input:child.stdout,crlfDelay:Infinity});
    lines.on('line', text=>{
        try {
            const packet=JSON.parse(text);
            if (packet.event === 'host') throw Error('Unexpected interactive host request: '+packet.method);
            if (packet.event) return;
            const task=pending.get(packet.id);
            if (!task) throw Error('Unexpected bridge response '+packet.id);
            pending.delete(packet.id);
            if (packet.error) task.reject(Error(task.method+' '+packet.error));
            else task.resolve(packet.result);
        } catch (error) { fail(error); }
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
        if (failure) return reject(failure);
        const id='smoke-'+(++counter);
        const timer=setTimeout(()=>fail(Error(method+' timed out. '+diagnostic)),120000);
        pending.set(id,{method,resolve:r=>{clearTimeout(timer);resolve(r);},reject:e=>{clearTimeout(timer);reject(e);}});
        child.stdin.write(JSON.stringify({id,method,params})+'\n');
    });
    const close=async()=>{
        const timer=setTimeout(()=>child.kill('SIGKILL'),10000);
        child.stdin.end();
        await exited;
        clearTimeout(timer);
        if (failure) throw failure;
    };
    return {call,close};
}

async function start(env) {
    const server=bridge(env);
    try {
        const boot=await server.call('bootstrap');
        assert.equal(boot.settings.networkMode,'offline');
        assert.equal(path.resolve(boot.literatureDirectory),path.resolve(env.VOLTF_NATIVE_DATA,'literature'));
        await assert.rejects(server.call('health'),/未开放/);
        await assert.rejects(server.call('marketInstall',{path:'not-a-package.nexoagent'}),/仅可安装/);
        return server;
    } catch (error) {
        await server.close();
        throw error;
    }
}

async function exported(call,query) {
    const result=await call('marketReadResultExport',query);
    const bytes=Buffer.from(result.base64,'base64');
    return {bytes,report:JSON.parse(bytes.toString('utf8')).report};
}

async function run() {
    await fs.mkdir(base,{recursive:true,mode:0o700});
    const scratch=await fs.mkdtemp(path.join(base,'Nexo-smoke-'));
    console.log('Workspace',scratch);
    const env=await testEnvironment(scratch);
    const exportsDir=path.join(scratch,'exports');
    await fs.mkdir(exportsDir);
    const records=[],chats=[];
    const first=await start(env);
    try {
        const {call}=first;
        const blank=await call('createSession');
        assert(blank.id);
        assert.equal((await call('sessionGet',{id:blank.id})).id,blank.id);
        const studies=(await call('windows.studies')).items;
        assert.deepEqual(studies.map(v=>v.key).sort(),Object.keys(EXPECTED).sort());
        const market=(await call('marketList')).items;
        for (const study of studies) {
            const reference=EXPECTED[study.key];
            assert.equal(study.sha256,reference.sha256);
            assert.deepEqual(study.cases.map(v=>v.metric).sort(),Object.keys(reference.results).sort());
            const entry=market.find(v=>v.official&&v.ref.id===study.id);
            assert(entry,'Missing official extension '+study.key);
            if (!entry.installed) await call('marketInstall',{ref:entry.ref});
            const chat=await call('marketStart',{ref:entry.ref});
            assert.equal(chat.marketAgent.ref.id,study.id);
            assert.equal(chat.marketAgent.official,true);
            chats.push(chat.id);
            const request={id:chat.id,studyKey:study.key};
            await assert.rejects(call('windows.runStudy',{...request,analysis:'unregistered question'}),/请选择当前学科/);
            for (const [index,item] of study.cases.entries()) {
                const response=await call('windows.runStudy',{...request,analysis:item.metric});
                const message=response.messages.at(-1);
                assert(message.marketResult,message.text?.slice(0,320)||'No market result');
                const query={id:response.id,messageId:message.id};
                const {bytes,report}=await exported(call,query);
                const expected=reference.results[item.metric];
                assert(Number.isFinite(report.value)&&Math.abs(report.value-expected)<=1e-8*Math.max(1,Math.abs(expected)),
                    study.key+' '+item.metric+' expected '+expected+' received '+report.value);
                assert.equal(report.metric,item.metric);
                assert.equal(report.question,item.question);
                assert.equal(report.unit,item.unit);
                assert.equal(report.doi,study.doi);
                assert.equal(report.sha256,reference.sha256);
                assert(Number.isSafeInteger(report.rows)&&report.rows>0);
                const preview=await call('marketResultPreview',query);
                assert(preview.resultCard.fields.some(field=>field.label==='计算值'&&field.value===report.value));
                const evidence=await call('marketInputEvidence',{...query,port:'file'});
                assert.equal(evidence.sha256,reference.sha256);
                if (evidence.kind==='file') assert.equal(sha(Buffer.from(evidence.base64,'base64')),reference.sha256);
                const filename=study.key+'-'+(index+1)+'.json';
                await fs.writeFile(path.join(exportsDir,filename),bytes,{flag:'wx',mode:0o600});
                records.push({...query,filename,expected,actual:report.value,source:report.sha256,
                    receipt:message.marketResult.receipt,exportSha256:sha(bytes)});
            }
            console.log('Verified',study.key,study.cases.length);
        }
    } finally { await first.close(); }
    assert.equal(records.length,55);
    const second=await start(env);
    try {
        const market=(await second.call('marketList')).items;
        for (const id of chats) {
            const chat=await second.call('sessionGet',{id});
            assert(market.some(v=>v.official&&v.installed&&v.ref.id===chat.marketAgent.ref.id));
            for (const entry of records.filter(v=>v.id===id)) {
                assert.deepEqual(chat.messages.find(v=>v.id===entry.messageId)?.marketResult?.receipt,entry.receipt);
                const {bytes}=await exported(second.call,{id,messageId:entry.messageId});
                assert.equal(sha(bytes),entry.exportSha256);
                entry.reopened=true;
            }
        }
    } finally { await second.close(); }
    assert(records.every(v=>v.reopened));
    const summary={platform:process.platform,arch:process.arch,node:process.versions.node,bridge:'windows/server.cjs',
        chats:chats.length,verified:records.length,reopened:records.filter(r=>r.reopened).length,records};
    await fs.writeFile(path.join(scratch,'report.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log('PASS',summary.platform,summary.arch,summary.chats,'sessions',summary.verified,'exports',summary.reopened,'reopened');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
