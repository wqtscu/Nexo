const DEFAULTS=Object.freeze({language:'zh-Hans',theme:'system',accent:'blue',density:'comfortable',textSize:13,sendMode:'enter',reduceMotion:false,providerSharksEnabled:true,promptMode:'economy',exportFormat:'png',includeProject:false,chatWidth:32});
const enums={language:['zh-Hans','zh-Hant','en','ja','ko'],theme:['light','dark','system'],accent:['sage','blue','violet'],density:['comfortable','compact'],sendMode:['enter','ctrlEnter'],promptMode:['economy','full'],exportFormat:['images','svg','pdf','png','pptx','all']};
function validate(input={}){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('设置格式无效');const result={};
 for(const [k,v] of Object.entries(input)){
  if(!(k in DEFAULTS))throw Error('未知设置项：'+k);
  if(enums[k]&&!enums[k].includes(v))throw Error('设置选项无效：'+k);
  if(['reduceMotion','includeProject','providerSharksEnabled'].includes(k)&&typeof v!=='boolean')throw Error('设置需要开关值：'+k);
  if(k==='textSize'&&![13,14,15,16].includes(v))throw Error('界面字号无效');
  if(k==='chatWidth'&&(!Number.isFinite(v)||v<26||v>55))throw Error('聊天区域宽度无效');
  result[k]=v;
 }
 return result;
}
function read(value){try{return {...DEFAULTS,...validate(value||{})}}catch{return {...DEFAULTS}}}
module.exports={DEFAULTS,validate,read};
