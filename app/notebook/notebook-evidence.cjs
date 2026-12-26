'use strict';
const {createHash}=require('node:crypto');
const purposes=new Set(['related','method','comparison','supports','contradicts','hypothesis']);
// PDFKit and the index may differ in line wrapping/ligatures. No fuzzy matching:
// scientific numbers, punctuation and case must still match the saved PDF text.
const normalized=value=>String(value||'').normalize('NFKC').replace(/\u00ad/g,'').replace(/-\s*\r?\n\s*/g,'').replace(/\s+/g,'');
async function validate(handlers,link,oldLinks=[]){
 const excerpt=link.excerpt||'';
 if(typeof excerpt!=='string'||excerpt.length>12000)throw Error('文献摘录最多 12000 字');
 const page=link.page??1;if(!Number.isInteger(page)||page<1)throw Error('引用页码无效');
 const anchor=link.pdfAnchor;
 if(anchor!==undefined&&(!Number.isSafeInteger(anchor?.offset)||anchor.offset<0||anchor.offset>0x7fffffff||
    !Number.isSafeInteger(anchor.length)||anchor.length<1||anchor.length>24000||
    typeof anchor.pageHash!=='string'||!/^[a-f0-9]{64}$/.test(anchor.pageHash)||!excerpt))throw Error('PDF 选区位置无效');
 const previous=oldLinks.find(x=>x.kind==='literature'&&x.projectId===link.projectId&&x.documentId===link.documentId&&(x.page||1)===page&&(x.excerpt||'')===excerpt&&x.pdfAnchor?.offset===anchor?.offset&&x.pdfAnchor?.length===anchor?.length&&x.pdfAnchor?.pageHash===anchor?.pageHash&&(!link.indexRevision||x.indexRevision===link.indexRevision)&&(!link.sha256||x.sha256===link.sha256));
 const purpose=link.purpose||'related';if(!purposes.has(purpose))throw Error('文献关联用途无效');
 const note=link.note||'';if(typeof note!=='string'||note.length>2000)throw Error('证据说明最多 2000 字');
 const expectedSha256=previous?.sha256||link.sha256,indexRevision=previous?.indexRevision||link.indexRevision;
 const source=await handlers.literatureSource({projectId:link.projectId,documentId:link.documentId,page,...(expectedSha256?{expectedSha256}:{}),...(indexRevision?{indexRevision}:{}),...(previous?{includeArchived:true}:{})});
 if(excerpt){
  const text=normalized(excerpt);
  if(!text.length||(!anchor&&text.length<8))throw Error('请选择至少 8 个字符的原文片段');
  if(![source.pageText,source.rawPageText].some(value=>normalized(value).includes(text)))throw Error('所选摘录与该页原文不一致，请重新选择单页中的连续段落');
 }
 const d=source.document,sha=createHash('sha256').update(JSON.stringify([link.projectId,d.id,d.sha256,source.indexRevision,page,excerpt,...(anchor?[anchor.offset,anchor.length,anchor.pageHash]:[])])).digest('hex');
 return {kind:'literature',id:'evidence:'+sha,projectId:link.projectId,documentId:d.id,title:d.title,sha256:d.sha256,indexRevision:source.indexRevision,page,pageLabel:source.pageLabel,excerpt,...(anchor?{pdfAnchor:{offset:anchor.offset,length:anchor.length,pageHash:anchor.pageHash}}:{}),purpose,note,sectionTitle:source.sectionTitle||'',sectionRole:source.sectionRole||'other',verification:excerpt?'exact-normalized-page-text':'document-reference'};
}
module.exports={validate,normalized,purposes};
