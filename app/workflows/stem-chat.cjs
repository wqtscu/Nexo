'use strict';
const path = require('node:path');
const c = require('./contract.cjs');
const stem = require('./stem-workflow.cjs');
const chat = require('./chat-capabilities.cjs');
const {transient} = require('../agent/feedback-memory.cjs');

// Translate corrections into validated inputs of the versioned tool. Never edit
// a published workflow in place or infer the crystal structure from an FFT.
function intent(text) {
    if (/不要|不许|不需要|不用|先别|取消|暂不|怎么|原理|如何|为什么|举例|示例|do not|don't|how to/iu.test(text)) return;
    const changes = {};
    if (/暗(?:点|斑|原子)|负衬度|dark (?:spots?|columns?)/iu.test(text)) changes.polarity='dark';
    if (/亮(?:点|斑|原子)|正衬度|bright (?:spots?|columns?)/iu.test(text)) changes.polarity='bright';
    if (/取向.{0,14}(?:只有|就|只要|仅|保留|显示|为).{0,4}[一1]|[一1]个(?:主|晶格|原子|晶体)?取向|主(?:导|要)?(?:层|条纹|晶格)?(?:方向|取向)|single (?:orientation|direction)/iu.test(text)) changes.display='principal';
    if (/全部(?:反射|峰|条纹|取向)|分区(?:取向|条纹)|所有(?:条纹|反射|取向)|多方向|all reflections/iu.test(text)) changes.display='reflections';
    if (/灰度(?:原图|图像|图)|(?:恢复|查看|显示|打开).{0,6}原图/iu.test(text)) changes.display='gray';
    if (/染色|着色|上色|伪彩|暖金|铜棕|colori[sz]e/iu.test(text)) {
        if (/点图|只给(?:原子|点)|坐标染色|只染点|热力图|蓝色|红色|绿色|彩虹|viridis|jet\b/iu.test(text)) return;
        changes.display='gold';
    }
    if (!Object.keys(changes).length && !stem.asksToRun(text)) return;
    return changes;
}

const sourceMessage = s => s.messages.findLast(m=>m.marketResult?.inputs?.file?.name?.toLowerCase().endsWith('.dm4') &&
    m.marketResult.workflow?.id===stem.identity.id);

function plan(s,selected,text) {
    if (s.teamConfig?.enabled || s.marketAgent && s.marketAgent.ref.id!==stem.identity.id) return;
    const changes=intent(text);
    if (!changes) return;
    if (selected.length) {
        if (selected.length!==1 || selected[0].kind!=='workflow_file' || !/\.dm4$/iu.test(selected[0].filename)) return;
        return {fileId:selected[0].id,changes};
    }
    const prior=sourceMessage(s);
    if (!prior || !Object.keys(changes).length && !/重新|再做|再跑|重试|原图|原始|刚才|上次/u.test(text)) return;
    const last=s.messages.findLast(m=>m.marketResult || m.role==='user' && m.workflowFiles?.length);
    if (last!==prior && !/原子|取向|原图|STEM|DM4/iu.test(text)) return;
    return {prior,changes};
}

function install({handlers,store,savedOutputs,officialEntries,getLanguage}) {
    handlers._runStem = async (s,request,text,signal,progress) => {
        const library=store();
        const entry=(await officialEntries()).find(x=>x.ref.id===stem.identity.id && x.ref.version===stem.identity.version);
        c.requireThat(entry && entry.agent.workflow.digest===c.refOf(stem.definition(stem.identity)).digest,
            '本机缺少匹配的内置 STEM 工具，请使用包含新版工具目录的 Nexo。');
        const attachment=s.workflowAttachments?.find(x=>x.id===request.fileId);
        let input=request.direct||attachment, bytes;
        if (request.prior) {
            // Read through the session/project receipt checks, including in branches.
            const {receipt,context}=savedOutputs(s.id,request.prior.id);
            input=receipt.inputs.file;
            c.requireThat(context && context.origin!=='example' && input?.sha256,'样例或旧记录缺少实测原件，请选择本次数据。');
            // The verified replay store already has the original. Do not attach
            // it to the conversation or reopen the user's directory on a rerun.
            bytes=library.replay.read(receipt.id,'file');
        } else if (input) {
            if(request.direct) {
                const fs=require('node:fs/promises');
                c.requireThat(await fs.realpath(input.path)===input.path,'原始文件位置已改变，请重新选择。');
            }
            bytes=await require('./service.cjs').readBytes(input.path,c.limits.file);
        }
        c.requireThat(input && path.extname(input.name).toLowerCase()==='.dm4','请指定一个原始 DM4 文件。');
        c.requireThat(bytes && c.sha256(bytes)===input.sha256,'原始快照不可用或校验失败，请重新选择原始 DM4。');
        signal.throwIfAborted();
        const {agent,ref}=library.installAgent(entry.document);
        const project=chat.projectOf(s);
        const previous=library.toolPreferences.effective(ref,project).parameters;
        const changes=request.changes;
        const parameters={...stem.defaults,...previous,...changes};
        const source=chat.runSource(s,'chat',attachment?{attachments:{file:attachment.id}}:{});
        const result=await chat.run(library,agent,{...parameters,file:{name:input.name,base64:bytes.toString('base64')}},
            signal,event=>progress(event.title),source);
        signal.throwIfAborted();
        const message=chat.description(agent,result,getLanguage(),library.resolve(agent.workflow).title);
        const summary=result.outputs.summary;
        c.requireThat(summary && summary.display===parameters.display && summary.peak_polarity===parameters.polarity,'工具输出与要求不符，未更新偏好。');
        const remember={...changes};
        if (remember.display==='principal' && !summary.principal_row) delete remember.display;
        if (remember.polarity && !summary.candidate_count) delete remember.polarity;
        // A one-off LUT request does not change future atom detection.
        if (['gray','gold'].includes(remember.display) && !/以后|记住|保存|默认|今后/u.test(text)) delete remember.display;
        if (Object.keys(remember).length && !transient.test(text)) {
            library.toolPreferences.remember(ref,{parameters:remember},project);
            message.marketResult.savedPreferences=remember;
        }
        const sourceId=attachment?.id||request.prior?.marketResult?.sourceFileId;
        if(sourceId)message.marketResult.sourceFileId=sourceId;
        return message;
    };
}
module.exports={intent,plan,install};
