'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {KINDS,chartKind}=require('./style-memory.cjs');
const {PLOT_NAMES}=require('./plot-actions.cjs');
function kind(value){
 if(typeof value!=='string'||!value.trim()||value.length>60||/[\u0000-\u001f]/.test(value))throw Error('请选择或填写图型');
 const text=value.trim();return KINDS.includes(text)?text:(chartKind(null,text)||text);
}
function current(settings,value){
 const reference=settings.styleReferences?.find(item=>item.kind===value);
 const saved=settings.plotStyleMemory?.find(item=>item.kind===value);
 if(saved && ['confirmed','reference'].includes(saved.state) && saved.updatedAt>=reference?.updatedAt &&
    saved.reference?.sha256!==reference.reference?.sha256)return;
 return reference;
}
function source(settings,kind){
 const item=current(settings,kind)?.reference||settings.plotStyleMemory?.find(item=>item.kind===kind)?.reference;
 if(item?.sha256)return {name:item.name,sha256:item.sha256};
}
function list(settings){return (settings.styleReferences||[]).map(item=>({...item,label:PLOT_NAMES[item.kind]||item.kind}));}
function nativeStyle(item){
 if(!item)return {};
 const geometry=item.provenance?.geometry,patch={...item.styleDefaults};
 if(patch.axes_background!==undefined)patch.axes_gradient=null;
 if(geometry){const [left,bottom,width,height]=geometry.axes_bounds;Object.assign(patch,{width_mm:geometry.width_mm,height_mm:geometry.width_mm/geometry.image_aspect,margins:[left,left+width,bottom,bottom+height]});}
 return patch;
}
async function store({root,settings,saveSettings,draft,chartType,figureId}){
 const chart=kind(chartType),image=draft.reference;
 const folder=path.join(root,'style-library',image.sha256);await fs.mkdir(folder,{recursive:true});
 const target=path.join(folder,image.mime==='image/jpeg'?'reference.jpg':'reference.png');
 if(path.resolve(image.path)!==path.resolve(target))await fs.copyFile(image.path,target,require('node:fs').constants.COPYFILE_EXCL).catch(async error=>{if(error.code!=='EEXIST')throw error;const bytes=await fs.readFile(target);if(require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==image.sha256)throw Error('参考图库文件校验失败');});
 const item={kind:chart,name:draft.name,reference:{...image,path:target,preview:target},styleDefaults:structuredClone(draft.styleDefaults),provenance:structuredClone(draft.provenance),figureId:figureId||null,updatedAt:Date.now()};
 const previous=settings.styleReferences;
 settings.styleReferences=[item,...(previous||[]).filter(entry=>entry.kind!==chart)];
 try{await saveSettings();}catch(error){settings.styleReferences=previous;throw error;}
 return item;
}
module.exports={source,kind,current,list,nativeStyle,store};
