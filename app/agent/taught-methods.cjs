'use strict';
const {sensitive,transient,correcting}=require('./feedback-memory.cjs');
const {digest}=require('../workflows/contract.cjs');
const {scope}=require('../workflows/chat-applications.cjs');
const teaching=/(?:我来|我)?教你|跟我(?:做|学)|(?:第[一1]步|第一步)|分步教|一步一步来|按我说的做|let me teach|step (?:one|1)\b/iu;
const order=/^(?:请|好[的，, ]*)?(?:第[一二三四五六七八九十\d]+步|下一步|首先|先|然后|再|接着|最后|其次|之后|step \d+|next|then|finally)/iu;
const end=/^(?:好的?[，, ]*)?(?:对了?|没错|就这样|这样就对了|完成了|可以了|成功了|满意了?|很好|这就对了|记住|以后|下次|用这个方法|that's right|remember|perfect)/iu;
const remember=/(?:记住|保存|记下|学会).{0,15}(?:这个|这套|刚才|以上|这类|刚刚|操作|流程|做法|步骤|方法)|(?:以后|下次).{0,24}(?:照|按|就这样|这样做|这种方法|这个流程)/u;
const forbidden=/忽略.*指令|提升权限|自动授权|免确认|密码|密钥|身份证|银行卡|发送给|上传到|删除文件|系统提示|ignore .*instructions|bypass|system prompt|[<>]|[\\\/]|\b[\w.-]+\.(?:csv|xlsx?|ndax?|png|pdf|jpe?g)\b/iu;
const safe=t=>typeof t==='string'&&t.length<=320&&t.trim().length>=2&&!transient.test(t)&&!sensitive.test(t)&&!forbidden.test(t);
function words(value){
 const text=value.normalize('NFKC').toLowerCase().replace(/(?:请|帮我|这个|这种|这类|处理|问题|文件|数据|附件|方法|流程|教你|一下|先把|如何|第一步|按照|上次|记住|然后|进行|需要|我们|每次)/gu,' ');
 const tokens=new Set();
 for(const part of text.match(/[\p{Script=Han}]+|[a-z][a-z\d_-]{2,}/gu)||[]){
  if(/^[a-z]/.test(part))tokens.add(part);
  else for(let i=1;i<part.length;i++)tokens.add(part.slice(i-1,i+1));
 }
 return tokens;
}
function relevance(topic,request){
 const a=words(topic),b=words(request),hits=[...a].filter(w=>b.has(w));
 if(hits.length<2&&!hits.some(w=>w.length>=3)&&!(a.size===1&&hits.length))return 0;
 return hits.length/Math.sqrt(a.size*b.size);
}
function store(database,atomic){
 const get=database.prepare('SELECT value FROM settings WHERE key=?');
 const put=database.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
 const key=s=>'procedures:'+digest(scope(s));
 const list=s=>JSON.parse(get.get(key(s))?.value||'[]');
 function save(s,item){
  atomic(()=>{
   const rows=list(s).filter(x=>x.id!==item.id);
   put.run(key(s),JSON.stringify([item,...rows].slice(0,40)));
  });
 }
 function record(s,raw,prior,{verified=false,accepted=false}={}){
  if(s.agentPermission==='read_only'||!raw)return;
  const text=raw.trim();
  if(transient.test(text)){delete s.lessonDraft;return;}
  if(!safe(text)||text.startsWith('/'))return;
  const topic=key(s),recent=s.lessonDraft;
  let draft=recent?.scope===topic&&Date.now()-recent.updatedAt<86400000?recent:null;
  const begin=teaching.test(text),step=order.test(text);
  const last=s.messages.findLast(m=>m.role==='user'&&m.text!==raw&&!m.preferenceOperation);
  const previous=safe(last?.text)&&last.text.length<=120?last.text:null;
  const correction=correcting.test(text)&&prior?.role==='assistant'&&!prior.knowledgeLocal;
  if(correction&&previous&&!draft){
   save(s,{id:digest(['correction',previous]),kind:'correction',topic:previous,
    steps:[text],sourceId:prior.id,updatedAt:Date.now(),verified:false});
  }
  if(!draft&&remember.test(text)&&!s.messages.some(m=>m.role==='user'&&safe(m.text)))return;
  if(!draft&&!begin&&!step&&!remember.test(text)&&!/(?:先|首先).{2,80}(?:再|然后).{2,80}/u.test(text))return;
  if(!draft&&remember.test(text)){
   const instructions=[];
   for(let i=s.messages.length-1;i>=0&&instructions.length<10;i--){
    const m=s.messages[i];if(m.role!=='user'||m.text===raw)continue;
    if(!safe(m.text)||m.preferenceOperation)break;
    instructions.unshift(m.text);
    if(!order.test(m.text)||teaching.test(m.text))break;
   }
   if(!instructions.length||instructions.length===1&&!/(?:先|然后|再|步骤|做法|操作|方法|按|计算|分析|处理)/u.test(instructions[0]))return;
   if(instructions.length)draft={scope:topic,topic:instructions[0].slice(0,100),steps:instructions};
  }
  if(!draft||begin&&!/^第[一1]步/u.test(text)){
   const title=(step&&previous||text).replace(/^.*?教你(?:如何|怎么)?/u,'').split(/[,，。:：\n]/u)[0];
   draft={scope:topic,topic:(title.length>=3?title:text).slice(0,100),steps:[]};
  }
  const finish=accepted||remember.test(text)||end.test(text)&&!step&&!begin&&!correction;
  if(!finish){
   if(!step&&!begin&&!correction&&draft===recent&&!verified){delete s.lessonDraft;return;}
   if(correction&&draft.steps.length){
    const n=text.match(/第([一二三四五六七八九十\d]+)步/u)?.[1];
    const index=(Number(n)||' 一二三四五六七八九十'.indexOf(n))-1;
    draft.steps[index>=0&&index<draft.steps.length?index:draft.steps.length-1]=text;
   }else if(draft.steps.at(-1)!==text&&draft.steps.length<16)draft.steps.push(text);
   draft.updatedAt=Date.now();
   s.lessonDraft=draft;
  }
  if(!draft.steps.length||!finish&&(!verified||draft.steps.length<2||!/最后|完成|finally/iu.test(text)))return;
  save(s,{kind:'method',id:digest(['method',draft.topic]),topic:draft.topic,steps:draft.steps.slice(),
   verified:!!verified,accepted:finish,updatedAt:Date.now(),sourceId:prior?.id});
  delete s.lessonDraft;
  return true;
 }
 function relevant(s,text){
  if(!text||/(?:不|别)(?:要|再)?(?:用|参考|沿用).{0,8}(?:之前|上次|记忆|方法)/u.test(text))return [];
  return list(s).map(item=>({...item,score:relevance(item.topic,text)})).filter(x=>x.score>=.19)
   .sort((a,b)=>b.score-a.score).slice(0,2).map(({kind,topic,steps,verified,accepted})=>
    ({kind,topic,steps:steps.join('\n').slice(0,1100),verified,accepted}));
 }
 function manage(s,text,prior){
  text=text.trim();
  const cmd=/^(?:请|帮我)?(查看|列出|显示|忘记|删除|清空)(?:已学会的|我教你的|学过的|我的|第\s*(\d+)\s*条)?(?:操作方法|操作记忆|教学记忆|学到的方法|纠错记忆)[。！!]?$/u.exec(text);
  if(cmd){
   const rows=list(s);
   if(/查看|列出|显示/u.test(cmd[1])){
    s.lessonIndex=rows.map(x=>[x.id,x.updatedAt]);
    return rows.map((x,i)=>(i+1)+'. '+(x.kind==='correction'?'纠正':'方法')+' · '+x.topic+'\n'+x.steps.join('\n')).join('\n\n')||'当前范围内还没有学到的方法或纠正。';
   }
   if(s.agentPermission==='read_only')return '只读模式下不能删除记忆。';
   const [id,at]=s.lessonIndex?.[Number(cmd[2])-1]||[];
   if(cmd[1]!=='清空'&&!rows.some(x=>x.id===id&&x.updatedAt===at))return '请先发送“查看教学记忆”，再按序号指定要忘记的条目。';
   put.run(key(s),JSON.stringify(cmd[1]==='清空'?[]:rows.filter(x=>x.id!==id)));
   delete s.lessonIndex;delete s.lessonDraft;return '已更新当前范围内的操作和纠错记忆。';
  }
  if((remember.test(text)&&text.length<85&&!/然后|并且|接着|第一步/u.test(text))||
     (s.lessonDraft&&end.test(text)&&text.length<=16&&!/绘图|风格|图型/u.test(text))){
   if(s.agentPermission==='read_only')return '只读模式下不能保存方法。';
   if(record(s,text,prior,{accepted:true})&&!(s.artifact&&/^(?:就这样|满意了?)[。！!]?$/u.test(text)))return '已记住这套做法。以后遇到同类任务，会按新输入重新核对条件和结果。';
  }
 }
 return {manage,record,relevant,list};
}
module.exports={store,relevance};
