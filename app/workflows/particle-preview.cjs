'use strict';
const path = require('node:path');
const c = require('./contract.cjs');
const {readBytes} = require('./service.cjs');

function measurements(outputs) {
    if (!c.object(outputs)) return;
    const candidates = [outputs,...Object.values(outputs)].filter(obj => c.object(obj) &&
        Array.isArray(obj.particles) && obj.particles.length && obj.particles.length <= 10000 &&
        obj.count === obj.particles.length && Number.isFinite(obj.nm_per_px) && obj.nm_per_px > 0 &&
        Number.isFinite(obj.d50_nm) && obj.d50_nm > 0);
    if (candidates.length !== 1) return;
    const {particles,count,d50_nm,nm_per_px} = candidates[0];
    if (!particles.every(row => c.object(row) && ['x_px','y_px','diameter_nm'].every(k=>Number.isFinite(row[k])) &&
        row.diameter_nm>0 && row.x_px>=0 && row.y_px>=0)) return;
    const ds = particles.map(p=>p.diameter_nm).sort((a,b)=>a-b);
    const median = (ds[(count-1)>>1]+ds[count>>1])/2;
    if (Math.abs(median-d50_nm) > Math.max(1e-6,.01*median)) return;
    return {count,d50_nm,nm_per_px,min_nm:ds[0],max_nm:ds[count-1],
        particles:particles.map(({x_px,y_px,diameter_nm})=>({x_px,y_px,diameter_nm}))};
}

function original(root, session, receipt, attachments) {
    const uuid = /^[\da-f-]{36}$/iu;
    const entries = Object.entries(receipt.inputs).filter(([,input])=>/\.png$/iu.test(input.name||''));
    if (entries.length !== 1 || !uuid.test(session.id)) return;
    const [[port,input]] = entries;
    const key = attachments?.[port];
    if (!uuid.test(key) || input.bytes > 8*1024**2) return;
    const item = session.workflowAttachments?.find(entry=>entry.id===key);
    if (!item || item.sha256 !== input.sha256 || item.name !== input.name || item.name !== path.basename(item.name)) return;
    if (root && item.path !== path.join(root,'projects',session.id,'workflow-files',key,item.name)) return;
    return item;
}

async function preview(root, {session,receipt,context,outputs}) {
    const item = original(root,session,receipt,context?.origin==='chat'?context.attachments:undefined);
    const measured = measurements(outputs);
    c.requireThat(item && measured, '颗粒预览数据不完整');
    const bytes = await readBytes(item.path, 8*1024**2);
    c.requireThat(c.sha256(bytes) === item.sha256 && bytes.length>=33 &&
        bytes.toString('hex',0,8)==='89504e470d0a1a0a' && bytes.toString('ascii',12,16)==='IHDR',
        '附件内容已改变，请重新选择文件');
    const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
    c.requireThat(width*height<=24000000 && measured.particles.every(p=>p.x_px<width && p.y_px<height &&
        p.diameter_nm/measured.nm_per_px<=2*Math.hypot(width,height)), '颗粒预览数据不完整');
    return {...measured,width,height,image:bytes.toString('base64')};
}


// A single explicit calibration is scientific input. Resolve the arithmetic
// locally before approval, hashing, execution or replay. Never derive a scale
// from a guessed magnification, previous image, file name or tool default.
function calibration(text) {
    if (typeof text !== 'string' || /不要|不用|忽略|误写|原来|不是|改成|改为|多张|分别|\b(?:ignore|wrong|instead|previous|not)\b/iu.test(text)) return;
    const scales = [...text.matchAll(/(?<![\da-z.,\-/+])(\d+(?:\.\d+)?)\s*(nm|纳米|µm|μm|微米)\s*(?:对应|等于|为|\/|=|corresponds to|over|for)\s*(\d+(?:\.\d+)?)\s*(?:px|pixels?|像素)(?![a-z])/giu)];
    if (scales.length !== 1 || /(?:nm|纳米|µm|μm|微米)\s*(?:\/|per)\s*(?:px|pixels?|像素)|nm_per_px\s*(?:=|为|是)/iu.test(text)) return;
    const [,length,unit,pixels] = scales[0];
    const nm_per_px = Number(length) * (/^(?:nm|纳米)$/iu.test(unit)?1:1000) / Number(pixels);
    if (Number.isFinite(nm_per_px) && nm_per_px>0) return nm_per_px;
}

function bindScale(command, installed, text) {
    if (command?.tool !== 'run_installed_agent' || installed?.files?.length !== 1) return;
    const args=command.args;
    const capability=installed.capabilities.find(item=>item.ref.digest===args.agentDigest);
    if (capability?.inputs?.nm_per_px?.type!=='number' || args.files?.length!==1 || args.files[0].id!==installed.files[0].id ||
        capability.inputs[args.files[0].port]?.type!=='file' || !c.object(args.parameters)) return;
    const nm_per_px=calibration(text);
    if (!nm_per_px) return;
    args.parameters={...args.parameters,nm_per_px};
}


// Narrow fast path for a single calibrated count/median request. Do not
// short-circuit mixed tasks, method comparisons, changes or a second image.
function simpleMeasurement(text) {
    return /\bD50\b|d50_nm|中位(?:粒径|数)/iu.test(text) && /颗粒|粒径|particles?/iu.test(text)
        && /标尺|比例尺|scale\s*bar/iu.test(text) && calibration(text)!==undefined &&
        !/比较|对比|对照组|对照样|给出.*建议|推荐|评估|评价|解释|分析原因|原因|为什么|如何|证明|峰|图表|分布|置信|分析误差|误差|建议|报告|作图|绘制|导出|均值|方差|标准差|平均|叠加|方法|分别|然后再|第二个|另一个|验证|如果|只有|除非|确认后|达标|D(?:10|90)|CSV|compare|explain|export|plot|why|average|if\b|only when|standard deviation|distribution|uncertainty|interpret|assess|recommend|median absolute deviation/iu.test(text);
}

function summary(text,stats,saved) {
    if (!simpleMeasurement(text) || !stats || !/\p{Script=Han}/u.test(text)) return;
    const {count,d50_nm,nm_per_px,min_nm,max_nm}=stats;
    if (![count,d50_nm,nm_per_px,min_nm,max_nm].every(v=>Number.isFinite(v)&&v>0)) return;
    if (!Number.isSafeInteger(count) || min_nm>d50_nm || d50_nm>max_nm ||
        Math.abs(nm_per_px/calibration(text)-1)>1e-6) return;
    const fmt = n=>String(+n.toPrecision(5));
    return '检出 **'+count+' 个颗粒**，按颗数计算的等效圆直径 **D50 为 '+fmt(d50_nm)+' nm**。'+
        '直径范围为 '+fmt(min_nm)+'–'+fmt(max_nm)+' nm，标定为 '+fmt(nm_per_px)+' nm/px。\n\n'+
        '可在原图上切换等效圆，核对贴靠和触边的颗粒。'+(saved?'工具已保存到本地工具。':'');
}
module.exports = {measurements,original,preview,calibration,bindScale,simpleMeasurement,summary};
