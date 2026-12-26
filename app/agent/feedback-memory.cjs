'use strict';
// Only host-authored, low-risk rules can be inferred across conversations.
// User-taught procedures and corrections have a separate scoped store.
const sensitive = /(?:密码|密钥|口令|令牌|私钥|身份证|password|api[ _-]?key|secret|bearer\s|token\s*[:=]|sk-[\w-]{12}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\/Users\/|[a-z]:\\|file:\/\/|https?:\/))/iu;
const transient = /(?:不(?:用|要)|别|禁止|无需)(?:再)?(?:保存|记录|记住|记下|学习)|(?:这次|本次|这一次|今天|临时|暂时|仅此一次|仅限当前)|\b(?:do not|don't|never) (?:remember|save|learn)|\b(?:this time|this run|today)\b/iu;
const correcting = /(?:不对|弄错|搞错|搞反|错了|理解错|误解|偏离|不是我|我要的|我说的是|我指的是|我的意思|应该是|我需要的是|不要再|别再|不是.{1,55}(?:而是|我要)|\b(?:wrong|instead of|i meant|not what i asked|you misunderstood)\b)/iu;
const intent = /(?:回答|回复|偏好|喜欢|倾向|希望|习惯|请用|请先|以后|今后|记住|按我的|别再|不要|我想要|i prefer|please|reply|answer|always)/iu;
const rules = [
 ['structure',/先.{0,5}(?:结论|结果)|结论.{0,3}(?:在前|放前)|conclusion first/iu,'回答先给结论，再说明必要依据。'],
 ['structure',/先.{0,5}(?:依据|证据|背景|分析)/u,'回答先讲依据，再给结论。'],
 ['detail',/简洁|简明|简短|精简|再短|别啰嗦|少说|简练|concise|brief/iu,'回复尽量简洁。'],
 ['detail',/详细(?:回答|解释|说明|一点|些)|详细的?回复|in detail/iu,'回复时详细解释依据。'],
 ['language',/(?:用|改成|改为)(?:简体)?中文(?:回答|回复|交流|说明|输出)|(?:回答|回复).{0,5}用中文|reply in chinese/iu,'用中文回答。'],
 ['language',/(?:用|改成|改为)(?:英文|英语)(?:回答|回复|交流|说明|输出)|(?:回答|回复).{0,5}用英文|reply in english/iu,'用英文回答。'],
 ['process',/(?:只|仅).{0,6}(?:当前|实时)状态|(?:不要|别|隐藏|少).{0,6}(?:罗列|显示|输出|展示)?.{0,4}(?:过程|中间步骤)/u,'只显示当前状态，回答保留结论、必要证据和待确认事项。'],
 ['format',/(?:不要|别|不用).{0,5}(?:列点|罗列|分点|列表|列清单)|no bullet/iu,'用连贯的短段落回答，避免罗列。'],
 ['format',/(?:用|改成|改为).{0,3}表格(?:回答|回复|展示|对比|列出|呈现)/u,'适合比较的内容用表格呈现。'],
 ['sources',/(?:标注|注明|附上|给出|保留|列出).{0,8}(?:来源|出处|页码|原始文件)/u,'说明依据时保留可核对的来源，有原页时标明页码。']
];
function infer(text) {
 if(!text||text.length>600||transient.test(text)||sensitive.test(text)||/[?？]|例如|比如|假如|如何|翻译|示例|原文|引文|引用以下|[“”「」`]/u.test(text))return [];
 if(!intent.test(text)&&!correcting.test(text))return [];
 const value=text.split(/而是|我要的是|我说的是|我的意思是|i meant/iu).at(-1);
 const found=new Map();
 for(const [topic,pattern,note] of rules){
  if(!pattern.test(value) || (['language','detail','structure'].includes(topic)&&/(?:不要|别|不用|不想|不喜欢|无需|不必).{0,5}(?:用|先|详细|简短|简洁)/u.test(value)))continue;
  if(found.has(topic))found.set(topic,null);else found.set(topic,{topic,note});
 }
 return [...found.values()].filter(Boolean);
}
function feedback(session,text,prior,answer) {
 if(session.agentPermission==='read_only'||!text||transient.test(text)||sensitive.test(text))return [];
 const previous=prior?.role==='assistant' && !prior.error && !prior.knowledgeLocal && !prior.preferenceOperation;
 const correction=previous && correcting.test(text);
 const explicit=/偏好|习惯|我(?:更)?喜欢|今后|以后|始终|每次|i prefer|always/iu.test(text);
 return infer(text).map(({topic,note})=>{
  const violated=answer?.text && ((topic==='format' && note.includes('短段落') && /(?:^|\n)\s*(?:[-*•]|\d+[.、])\s+/.test(answer.text)) ||
    (topic==='language' && note.includes('中文') && answer.text.length>60 && !/\p{Script=Han}/u.test(answer.text)));
  const origin=correction||violated?'correction':explicit?'preference':'repeated';
  return {topic,note,origin,...(origin==='correction'?{sourceId:(violated?answer:prior)?.id}:{})};
 });
}
function constraints(messages) {
 const seen=new Set(),result=[];
 for(let i=messages.length-1;i>=0&&result.length<3;i--){
  const m=messages[i],value=m.text?.trim();
  if(m.role!=='user'||!value||value.length>220||sensitive.test(value)||transient.test(value)||seen.has(value))continue;
  if(!correcting.test(value)&&!/(?:目标是|最终需要|必须保留|不能改|不得|请始终|do not change|the goal is)/iu.test(value))continue;
  seen.add(value);result.unshift(value);
 }
 return result;
}
module.exports={sensitive,transient,correcting,feedback,constraints,infer};
