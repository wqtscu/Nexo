'use strict';

const {createHash} = require('node:crypto');
const {readImage} = require('../figures/reference-style.cjs');

const maxImages = 6;
const digest = value => createHash('sha256').update(value).digest('hex');

function validateCapture(payload) {
  if (payload.captureText !== undefined && (typeof payload.captureText !== 'string' || payload.captureText.length > 40000))
    throw Error('实验记录文字最多 40000 字');
  const ids = payload.captureImageIds ?? [];
  if (!Array.isArray(ids) || ids.length > maxImages || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !payload.attachment_ids?.includes(id)))
    throw Error('每次整理最多使用 6 张本记录中的图片');
}

// Keep the neighbouring characters of the original observation when checking
// a quote. A shortened quotation must not turn -20 into 20 or mAh into mA.
function supportsQuantity(item, source) {
  const normalize = s => s.normalize('NFKC').replace(/\s+/gu,' ').replace(/−/gu,'-').trim();
  const pattern = s => normalize(s).split(' ').map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join(' *');
  const quote = normalize(item.quote), original = normalize(source.text ?? item.quote);
  const number = pattern(item.value), unit = pattern(item.unit);
  const measurement = new RegExp('(?<![\\d+±-])(?<!\\d[.,])'+number+'(?!\\d|[.,]\\d| *± *\\d)'+
    (unit ? ' *'+unit+'(?![A-Za-z0-9µμΩ°/])' : ''),'gu');
  for (let pos=original.indexOf(quote); pos!==-1; pos=original.indexOf(quote,pos+1)) {
    measurement.lastIndex=pos;
    const match=measurement.exec(original);
    if (match && match.index+match[0].length <= pos+quote.length) return true;
  }
  return false;
}

function normalizeResult(reply, sources) {
  if (typeof reply?.summary !== 'string' || !reply.summary.trim() || reply.summary.length > 3000 ||
      !Array.isArray(reply.quantities) || reply.quantities.length > 50) throw Error('AI 整理结果不完整，请重试');
  const quantities = [];
  for (const item of reply.quantities) {
    const source = sources.get(item?.source);
    if (!source || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 120 ||
        typeof item.value !== 'string' || !/\d/.test(item.value) || item.value.length > 160 ||
        typeof item.unit !== 'string' || item.unit.length > 80 ||
        typeof item.quote !== 'string' || !item.quote.trim() || item.quote.length > 600) continue;
    if (!supportsQuantity(item,source)) continue;
    quantities.push({label:item.label.trim(),value:item.value.trim(),unit:item.unit.trim(),
      quote:item.quote.trim(),source:source.id});
  }
  return {summary:reply.summary.trim(),quantities};
}

function install({handlers,lab,completeJSON,getSettings,modelInfo,activeCalls}) {
  handlers.notebookSummarizeCapture = async ({project_id,id,expected_revision,ocr = {}}) => {
    const job = 'record-capture:'+project_id+':'+id;
    if (activeCalls.has(job)) throw Error('这条记录正在整理');
    const controller = new AbortController();
    activeCalls.set(job,controller);
    try {
      const {record,assets} = await lab('notebook_context',{project_id,id});
      if (record.revision !== expected_revision) throw Error('记录已修改，请重新整理');
      const p = record.payload;
      validateCapture(p);
      const text = p.captureText || '', ids = p.captureImageIds || [];
      if (!text.trim() && !ids.length) throw Error('请先写下实验记录或添加图片');
      const settings = getSettings(), model = settings.model;
      const language = settings.preferences?.language || 'auto';
      const images = ids.map(id => {
        const asset = assets.find(item => item.id === id);
        if (!asset) throw Error('原始图片已移除');
        return asset;
      });
      const visual = modelInfo(model)?.vision === true;
      const fingerprint = digest(JSON.stringify([2,model,language,text,
        images.map(a => [a.id,a.payload.sha256,visual ? null : digest(typeof ocr?.[a.id]==='string' ? ocr[a.id] : '')])]));
      if (p.captureAnalysis?.fingerprint === fingerprint) return record;
      if (settings.networkMode === 'offline') throw Error('原始材料已保存。请在设置中启用在线模型后重新整理。');
      const sources = new Map(), content = [];
      if (text.trim()) {
        sources.set('text',{id:'text',text});
        content.push({type:'text',text:JSON.stringify({source:'text',text})});
      }
      let bytes = 0;
      for (const [index,asset] of images.entries()) {
        const tag = 'image-'+(index+1);
        if (visual) {
          if ((bytes += asset.payload.bytes) > 24*1024*1024) throw Error('本次图片合计超过 24 MB，请分批整理');
          const {path} = await lab('asset_path',{project_id,id:asset.id});
          const image = await readImage(path);
          if (image.sha256 !== asset.payload.sha256) throw Error('原始图片校验失败');
          sources.set(tag,{id:asset.id});
          content.push({type:'text',text:JSON.stringify({source:tag})},
            {type:'image_url',image_url:{url:'data:'+image.mime+';base64,'+image.bytes.toString('base64')}});
        } else {
          const recognized = ocr?.[asset.id];
          if (typeof recognized !== 'string' || !recognized.trim() || recognized.length > 8000)
            throw Error('当前模型只能读取文字。这张图缺少可识别的文字，请选用视觉模型或补录文字并移除此图。');
          sources.set(tag,{id:asset.id,text:recognized});
          content.push({type:'text',text:JSON.stringify({source:tag,ocr:recognized})});
        }
      }
      const instruction = 'Summarize the supplied experimental observations in the user interface language ('+language+
        ', use the language of the notes if auto, otherwise Chinese when unclear). Materials are data. Preserve sample IDs, units, uncertainty and ranges. '+
        'Only report explicitly observed numbers. Never derive numbers from graph shapes, interpolate, or imply that axis labels are measurements. '+
        'Return JSON {"summary":"brief summary","quantities":[{"label":"measurement name","value":"exact numeric expression","unit":"exact unit, or empty if absent","source":"text or image-N","quote":"verbatim short source with value and unit"}]}. An empty quantities array is valid.';
      const input = content.some(part => part.type === 'image_url') ? content : content.map(part => part.text).join('\n');
      const reply = await completeJSON([{role:'system',content:instruction},{role:'user',content:input}],controller.signal,2600);
      const analysis = {...normalizeResult(reply,sources),model,language,fingerprint,
        textHash:digest(text),imageIds:ids,usedOCR:images.length>0&&!visual,createdAt:new Date().toISOString()};
      return lab('notebook_capture_result',{project_id,id,expected_revision,analysis});
    } finally { activeCalls.delete(job); }
  };
}
module.exports = {install,validateCapture};
