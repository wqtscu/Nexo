// A conversation owns independent figures; aliases keep the active figure explicit.
const {randomUUID}=require('node:crypto');
const defaults=require('../../resources/config-contract.json').default;
const fields=['config','template','datasetId','datasetPath','metadataPath','artifact','versions','recipe','templateSample','lastEdit','labAnalysis'];
function capture(s,f){for(const k of fields)f[k]=s[k];}
function activate(s,f){if(s.activeFigureId!==f.id){delete s.selection;s.editLocks={};}s.activeFigureId=f.id;for(const k of fields)s[k]=f[k];}
function sync(s){const f=s.figures?.find(x=>x.id===s.activeFigureId);if(f)capture(s,f);}
function trim(f){const removed=[];while(f.versions.length>3){let index=0;if(f.versions[index].id===f.artifact?.id)index=1;removed.push(f.versions.splice(index,1)[0]);}return removed;}
function ensure(s){
 if(s.figures)return [];
 const removed=[];s.figures=[];
 const groups=new Map();for(const a of s.versions||[]) {const key=a.config.plot_type;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(a);}
 for(const versions of groups.values()){
  versions.forEach((a,i)=>{a.versionNumber??=i+1});const a=versions.find(v=>v.id===s.artifact?.id)||versions.at(-1);
  const f={id:randomUUID(),title:a.config.style?.title||a.config.plot_type,config:a.config,template:a.config.template,datasetId:a.datasetId,artifact:a,versions,nextVersion:versions.length+1};
  removed.push(...trim(f));s.figures.push(f);if(a.id===s.artifact?.id)s.activeFigureId=f.id;
 }
 if(!s.figures.length){const f={id:randomUUID(),title:'待绘制',nextVersion:1};capture(s,f);f.versions??=[];s.figures.push(f);s.activeFigureId=f.id;}
 activate(s,s.figures.find(f=>f.id===s.activeFigureId)||s.figures[0]);return removed;
}
function select(s,id){sync(s);const f=s.figures.find(f=>f.id===id);if(!f)throw Error('图表不存在');activate(s,f);return f;}
function create(s,title='待绘制'){
 ensure(s);sync(s);if(s.figures.length>=30)throw Error('一个对话最多 30 张图');
 const config=structuredClone(defaults);if(s.researchMode){config.plot_type='scatter';config.style={...config.style,width_mm:118,height_mm:88,font_pt:9,marker_pt:3.3,marker_face:'series'};}config.template=s.template||defaults.template;config.style.palette=s.config?.style?.palette||'accessible';
 const f={id:randomUUID(),title,config,template:s.template,datasetId:s.datasetId,datasetPath:s.datasetPath,metadataPath:s.metadataPath,artifact:null,versions:[],recipe:null,templateSample:null,nextVersion:1};
 s.figures.push(f);activate(s,f);return f;
}
function commit(s,artifact){
 ensure(s);const f=s.figures.find(f=>f.id===s.activeFigureId);artifact.versionNumber=f.nextVersion++;artifact.figureId=f.id;
 s.artifact=artifact;s.versions=[...s.versions,artifact];capture(s,f);return trim(f);
}
function rename(s,id,title){ensure(s);sync(s);if(typeof title!=='string'||!title.trim()||title.length>80)throw Error('图名需要 1–80 个字符');const f=s.figures.find(f=>f.id===id);if(!f)throw Error('图表不存在');f.title=title.trim();return f;}
function remove(s,id){
 ensure(s);sync(s);const i=s.figures.findIndex(f=>f.id===id);if(i<0)throw Error('图表不存在');const [f]=s.figures.splice(i,1);
 s.deletedFigures??=[];s.deletedFigures.unshift({...f,deletedAt:Date.now()});
 if(s.activeFigureId===id){if(s.figures.length)activate(s,s.figures[Math.min(i,s.figures.length-1)]);else {const blank=create(s);blank.placeholderFor=id;blank.placeholderState=JSON.stringify({config:blank.config,template:blank.template,datasetId:blank.datasetId,title:blank.title});}}
 return f;
}
function restore(s,id){
 ensure(s);sync(s);if(s.figures.length>=30)throw Error('一个对话最多 30 张图');const i=(s.deletedFigures||[]).findIndex(f=>f.id===id);if(i<0)throw Error('回收图表不存在');
 const [f]=s.deletedFigures.splice(i,1);delete f.deletedAt;
 s.figures=s.figures.filter(blank=>!(blank.placeholderFor===id&&!blank.artifact&&!blank.versions.length&&blank.placeholderState===JSON.stringify({config:blank.config,template:blank.template,datasetId:blank.datasetId,title:blank.title})));
 s.figures.push(f);activate(s,f);return f;
}
module.exports={ensure,sync,select,create,commit,trim,rename,remove,restore};
