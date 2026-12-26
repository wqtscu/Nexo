// The same local, text-only surface is used by the desktop WebView and WKWebView.
globalThis.mountNexoSpace=async function(root,call){
 const host=document.createElement('div');host.style.height='100%';root.replaceChildren(host)
 const dom=host.attachShadow({mode:'open'}),$=selector=>dom.querySelector(selector)
 const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
 const date=x=>x?new Date(x).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—'
 const filters=['全部对话','待处理','进行中','置顶'],tabs=['跟进','动态','记忆','对话']
 let board,filter=0,tab=0,seq=0,busy=false,delay,disposed=false
 dom.innerHTML='<style>'+
 ':host{display:block;height:100%;color-scheme:light dark;--bg:#fff;--fg:#202427;--muted:#686e74;--line:#e7e9ea;--wash:#f6f7f8;--accent:#176557;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg)}'+
 '@media(prefers-color-scheme:dark){:host{--bg:#202123;--fg:#f1f2f3;--muted:#afb3b7;--line:#393a3c;--wash:#292b2e;--accent:#83d4be}}'+
 '*{box-sizing:border-box}section{display:flex;height:100%;flex-direction:column}header{padding:19px 22px 16px;border-bottom:1px solid var(--line)}h2,h3,p{margin:0}h2{font-size:21px;font-weight:620;letter-spacing:-.45px}h3{font-size:14px;margin:13px 0 9px}'+
 'button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}button[aria-pressed=true]{font-weight:650;text-decoration:underline;text-underline-offset:5px}button{min-height:28px}'+
 'button,input,select,textarea{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:7px 10px;min-width:0}input,textarea{width:100%}textarea{resize:vertical}button,summary{cursor:pointer}button{white-space:nowrap;font-size:13px}button:hover,summary:hover{background:var(--wash)}button:disabled{opacity:.5}.primary{color:var(--bg);background:var(--fg);padding:9px 15px}.primary:hover{background:var(--accent)}'+
 '.row,form,nav{display:flex;align-items:center;gap:7px}form{margin:9px 0}.top{justify-content:space-between}.small,small{color:var(--muted);font-size:12px;line-height:1.55}#goal{border-radius:12px;padding:10px 12px;font-size:15px}'+
 '.main{display:grid;grid-template-columns:minmax(0,1fr) minmax(290px,35%);flex:1;min-height:0}article,aside{display:flex;flex-direction:column;padding:15px 19px 0;min-width:0;min-height:0}aside{border-left:1px solid var(--line);padding:15px}nav{gap:3px;margin:0 0 10px}nav button,.flat{background:transparent;border-color:transparent;color:var(--muted)}nav button[aria-pressed=true]{background:var(--wash);color:var(--fg);font-weight:600}'+
 '.scroll{overflow:auto;overflow-wrap:anywhere;flex:1;min-height:0;padding-bottom:20px}.item{padding:13px 2px;border-bottom:1px solid var(--line)}.item:last-child{border-bottom:none}.title{display:block;text-align:left;font-size:14px;font-weight:580;max-width:100%;overflow:hidden;text-overflow:ellipsis;padding:2px 0;color:var(--fg);flex:1}'+
 '.excerpt{margin:5px 0;color:var(--muted);font-size:13px;line-height:1.45;display:-webkit-box;overflow:hidden;-webkit-line-clamp:2;-webkit-box-orient:vertical}.status{color:var(--accent);font-size:12px}.tag{font-size:12px;color:var(--muted);padding:3px 6px}.warn{color:#c6652b}summary{font-size:13px;padding:5px 0}details p{white-space:pre-wrap;margin:7px 0;line-height:1.5}#error{color:#d0602d}.note{padding:11px;background:var(--wash);border-radius:10px;margin:10px 0}.block{display:block}.block>*{margin-bottom:6px}.empty{padding:22px 4px;color:var(--muted);line-height:1.65}'+
 'section{padding:0 13px 12px}.main{display:flex;flex-direction:column}article,aside{flex:1;padding:4px 0;border:0}nav{flex:1;gap:1px;overflow:auto;margin:0}nav button{font-size:12px;padding:6px 8px}.row{flex-wrap:wrap}.top{flex-wrap:nowrap}.title{min-width:50px}.tag{font-size:11px}#filters{flex:none;margin-bottom:6px}#scope{margin-top:6px}#tabs button[aria-pressed=true]{background:var(--wash)}[hidden]{display:none!important}'+
 'select{max-width:100%;flex:1}.block select{width:100%}summary{min-height:28px;line-height:1.5}#brief{line-height:1.5}#brief:focus{outline:none}#brief .item .item{margin-left:8px}#brief .note p+p{margin-top:8px}#notice{font-size:13px;line-height:1.5}#error,.warn{color:#a14308}@media(prefers-color-scheme:dark){#error,.warn{color:#ffc08a}}'+
 '</style><section><div class="row top"><nav id="tabs"></nav><button class="flat" data-op="refresh" aria-label="刷新">↻</button></div><div id="error" role="alert"></div><div role="status" id="notice"></div><button id="updates" data-op="updates" hidden>有新动态，点击查看</button>'+
 '<div class="main"><article hidden><nav id="filters"></nav><input id="search" type="search" maxlength="220" aria-label="查找对话" placeholder="搜索标题、正文、项目或附件名"><small id="scope">正在加载本机对话…</small><div id="list" class="scroll"></div></article>'+
 '<aside><div id="side" class="scroll"></div></aside></div></section>'
 function button(op,label,id='',cls=''){
  return '<button type="button" data-op="'+op+'" data-id="'+escape(id)+'" class="'+cls+'">'+escape(label)+'</button>'
 }
 function nav(labels,current,action){
  return labels.map((t,i)=>'<button aria-pressed="'+(current===i)+'" data-op="'+action+'" data-id="'+i+'">'+escape(t)+'</button>').join('')
 }
 const empty=text=>'<div class="empty">'+escape(text)+'</div>'
 function list(){
  const rows=board.rows.filter(x=>[true,['待确认','待处理'].includes(x.status),x.status==='进行中',x.pinned][filter])
  $('#filters').innerHTML=nav(filters,filter,'filter')
  $('#scope').textContent='本机可见 '+board.total+' 条 · 当前 '+rows.length+' 条 · 不含归档与回收站'
  $('#list').innerHTML=rows.map(x=>'<div class="item"><div class="row">'+button('open',(x.pinned?'★  ':'')+x.title,x.id,'title flat')+'<span class="status">'+escape(x.status)+'</span></div>'+
   '<p class="excerpt">'+escape((x.match?x.match+' · ':'')+x.snippet)+'</p><div class="row top"><small>'+escape(x.project)+' · '+date(x.at)+'</small><div class="row">'+
   (x.retry?button('retry','用原附件重试',x.id,'tag'):'')+button('pin',x.pinned?'取消置顶':'置顶',x.id,'tag flat')+button('rename','改名',x.id,'tag flat')+'</div></div></div>').join('')||empty('当前范围没有匹配的对话。')
 }
 const kinds={question:'研究问题',sample:'样品',hypothesis:'假设',evidence:'证据',decision:'决定',experience:'经验',failure:'失败记录',idea:'想法',memory:'记忆',verification:'验证事项',record:'实验记录',dataset:'数据集',chat:'对话'}
 const every='<select name="every" aria-label="检查间隔"><option value="60">每小时</option><option value="15">每 15 分钟</option><option value="1440">每天</option><option value="10080">每周</option></select>'
 const option=(id,label,selected=false)=>'<option value="'+escape(id)+'"'+(selected?' selected':'')+'>'+escape(label)+'</option>'
 const group=(label,entries)=>entries.length?'<optgroup label="'+label+'">'+entries.join('')+'</optgroup>':''
 const summary=b=>'<p><strong>'+escape(b.title)+'</strong><br>支持 '+b.support+' · 反对 '+b.against+' · 待复核 '+b.stale+'<br><small>'+escape(b.next)+'</small></p>'
 let view=null,pins=[]
 function topicForm(projectId=''){
  const projects=board.scopes.filter(x=>x.mode==='project')
  return '<details class="item" id="newTopic"><summary>新建研究问题</summary><form id="question" class="block">'+
   '<textarea aria-label="研究问题" name="title" required maxlength="180" rows="2" placeholder="下一次组会想弄清什么？"></textarea>'+
   '<select aria-label="关联项目" name="projectId">'+option('','仅个人记录，不关联项目')+projects.map(p=>option(p.id,p.title,p.id===projectId)).join('')+'</select>'+
   '<button>保存到个人空间</button></form></details>'
 }
 function topicPicker(){
  const scopes=board.scopes||[],options=mode=>scopes.flatMap((x,i)=>x.mode===mode?[option(i,x.title+(x.project?' · '+x.project:''),x.mode===view?.mode&&x.id===view?.id)]:[])
  return '<h3>研究进展</h3>'+(scopes.length?'<form id="progress"><select name="scope" aria-label="研究问题或项目" required>'+option('','选择问题或项目')+
   group('研究问题',options('review'))+group('项目',options('project'))+'</select><button>查看</button></form>':'')+
   (view?progressView():'<p class="small">查看实验依据、待验证事项和历次决定。也可在聊天发送「/组会 名称」。</p>')+
   topicForm(view?.mode==='project'?view.id:'')
 }
 function noteForm(){
  const targets=view.items.filter(x=>x.kind==='hypothesis'||x.id===view.id)
  return '<details id="addNote" class="item"><summary>记录进展或下一步</summary><form id="note" class="block">'+
   '<select name="kind" aria-label="记录类型">'+['verification','hypothesis','evidence','decision','failure','experience','idea'].map(k=>option(k,kinds[k])).join('')+'</select>'+
   '<div class="block" id="plan"><input name="assignee" maxlength="80" placeholder="负责人（可选）" aria-label="负责人"><label>计划日期（可选）<input name="due" type="date"></label></div>'+
   '<div id="evidence" class="block" hidden><select name="relation" aria-label="与假设的关系">'+option('supports','支持')+option('opposes','反对')+option('about','只做记录，暂不判断')+'</select>'+
   '<select name="target" aria-label="对应问题或假设">'+targets.map(x=>option(x.id,x.title)).join('')+'</select></div>'+
   '<details><summary>引用对话、实验数据或文献</summary><div class="block"><select name="origin" aria-label="选择来源范围">'+option('','不引用')+
   group('对话',board.rows.map(x=>option('chat:'+x.id,x.title)))+group('实验项目',board.scopes.filter(x=>x.mode==='project').map(x=>option('project:'+x.id,x.title)))+option('library','选择文献集合…')+
   '</select><select name="pin" aria-label="选择具体来源" hidden></select><small id="originInfo" role="status"></small></div></details>'+
   '<input name="title" required maxlength="180" aria-label="摘要" placeholder="一句话摘要"><textarea name="body" rows="3" maxlength="6000" aria-label="说明或理由" placeholder="依据、理由或核查方法"></textarea>'+
   '<input name="source" maxlength="1200" aria-label="来源补充" placeholder="补充来源，例如实验编号或页码">'+
   '<button>保存到本问题</button><p class="small">仅写入个人空间，不分派任务、不发送通知给他人。</p></form></details>'
 }
 function progressItem(x){
  const m=board.objects.find(v=>v.id===x.id)
  const revise=m&&m.kind!=='sample'
  return '<details class="item"><summary>'+escape(kinds[x.kind])+' · '+escape(x.title)+'<br><small>'+escape(x.status)+(x.revision?' · v'+x.revision:'')+(x.at?' · '+date(x.at):'')+'</small></summary>'+
   '<p>'+escape(x.detail||'暂无补充说明')+'</p><div class="row">'+(x.chatId?button('open','打开来源对话',x.chatId,'tag'):'')+
   (x.kind==='question'&&view.mode==='project'?button('review','查看问题',x.id):'')+
   (m?.origin&&m.origin.kind!=='project'?button('inspect','核对来源',m.id,'tag'):'')+
   (m?button('history','历史版本',m.id,'tag flat'):'')+(revise?button('edit',x.kind==='verification'?'记录结果或调整计划':'修订',x.id,'tag'):'')+
   '</div>'+(x.rechecks||[]).map((r,i)=>button('recheck','复核与 v'+r.version+' 的关联',x.id+':'+i,'tag')).join('')+'<div class="detail"></div></details>'
 }
 function progressView(){
  const t=board.tasks.find(t=>t.progress&&t.mode===view.mode&&(t.focus||t.sourceId)===view.id)
  const groups=[['验证事项与决定',['verification','decision']],['假设与证据',['hypothesis','evidence']],['失败与经验',['failure','experience','idea','sample','memory']],['研究问题',['question']],['实验与数据',['record','dataset']],['关联对话',['chat']]]
  const sections=groups.map(([name,types])=>{
   const rows=view.items.filter(x=>types.includes(x.kind)).sort((a,b)=>Number(!!b.open)-Number(!!a.open)||(b.at||0)-(a.at||0))
   return rows.length?'<details class="item"><summary>'+name+' · '+rows.length+'</summary>'+rows.map(progressItem).join('')+'</details>':''
  })
  return '<div id="brief" tabindex="-1"><div class="row top"><strong>'+escape(view.title)+'</strong>'+button('collapse','收起','','flat')+'</div><p class="small">'+escape(view.summary)+'</p>'+
   (view.next.length?'<div class="note">'+view.next.map(x=>'<p>'+escape(x)+'</p>').join('')+'</div>':'')+
   (view.brief.length?'<details open><summary>证据复核 · '+view.brief.length+'</summary>'+view.brief.map(summary).join('')+'<small>仅统计关联记录，数量不能代替结论。</small></details>':'')+
   (t?task(t):'<form id="watchProgress">'+every+'<button>跟进变化</button></form><small>在本机建立当前快照，有变化才进入动态。</small>')+
   (view.mode==='review'?noteForm():'')+sections.join('')+'</div>'
 }
 function activity(e){
  return '<div class="item"><small>'+date(e.time)+'</small><h3>'+escape(e.query==='*'?'全部对话':e.query)+'</h3><p>'+escape(e.message)+'</p>'+
   (e.next||[]).map(text=>'<p class="small">'+escape(text)+'</p>').join('')+
   (e.brief?.length?'<details><summary>当时的证据复核</summary>'+e.brief.map(summary).join('')+'</details>':'')+
   e.items.map(x=>x.chatId?button('open',x.title,x.chatId,'title flat'):'<div class="small">'+escape([x.change,kinds[x.kind],x.title,x.status].filter(Boolean).join(' · '))+'</div>').join('')+
   (e.scope?button('showScope','查看当前进展',e.id,'tag'):'')+(e.seen?'':button('seen','标为已读',e.id,'tag flat'))+'</div>'
 }
 function task(t){
  const label=({conversations:'对话',watch:'记录',literature:'文献',project:'项目',review:'复核',remind:'提醒'})[t.mode]
  return '<div class="item"><strong>'+escape(t.query==='*'?'全部':t.query)+'</strong><div class="small">'+escape(label)+' · '+({1:'每分钟',15:'每 15 分钟',60:'每小时',1440:'每天',10080:'每周'})[t.interval]+' · '+(t.enabled?'跟进中':'已暂停')+'<br>上次检查 '+date(t.last)+'</div><p class="warn">'+escape(t.error)+'</p><p class="small">'+escape(t.lastSummary&&t.error?'上次成功读取 · '+t.lastSummary:t.lastSummary)+'</p><div class="row">'+(t.progress&&view?.id!==(t.focus||t.sourceId)?button('showTask','查看进展',t.id):'')+(t.enabled?button('run','立即检查',t.id):'')+button('toggle',t.enabled?'暂停':'恢复',t.id,'flat')+button('unfollow','撤销跟进',t.id,'flat')+'</div></div>'
 }
 function memory(x){
  return '<details class="item"><summary>'+escape(x.title)+'</summary><small>'+escape(kinds[x.kind])+' · v'+x.version+' · '+({open:'待复核',retired:'已停用',reviewed:x.kind==='verification'?'已记录结果':'已复核',disputed:'有争议'})[x.status]+'</small><p>'+escape([x.body,x.assignee,x.due,x.outcome].filter(Boolean).join(' · '))+'</p><small>'+escape(x.source||x.origin?.title||'未关联来源')+'</small>'+
  (x.origin?.mode==='chat'?button('open','来源对话',x.origin.sourceId,'tag flat'):'')+
  '<div class="row">'+button('history','历史版本',x.id,'tag')+(x.kind==='question'&&x.status!=='retired'?button('review','查看进展',x.id,'tag'):'')+(x.kind==='memory'?button('edit','更正',x.id,'tag')+button('forget','删除',x.id,'tag flat'):'')+'</div><div class="detail"></div></details>'
 }
 function side(){
  const labels=tabs.slice(),n=board.activity.filter(x=>!x.seen).length
  if(n)labels[1]+=' '+n
  $('#tabs').innerHTML=nav(labels,tab,'tab')
  $('article').hidden=tab!==3
  $('aside').hidden=tab===3
  if(tab===3)return
  if(tab===0)$('#side').innerHTML=topicPicker()+(view?'':'<h3>跟进任务</h3>'+(board.tasks.map(task).join('')||'<p class="small">还没有跟进任务。</p>')+'<h3>建议跟进</h3>'+(board.candidates||[]).map(x=>'<div class="item"><strong>'+escape(x.title)+'</strong><p class="small">'+escape(x.reason)+' · 从现在起 · 仅本机</p><div class="row">'+button('open','查看原文',x.id,'flat')+button('watchChat',x.interval===60?'每小时跟进':'每天跟进',x.id)+'</div></div>').join('')+'<h3>自定义跟进</h3><form class="block" id="watch"><input name="topic" placeholder="主题留空可跟进全部对话" maxlength="220" aria-label="跟进主题"><div class="row"><select name="every" aria-label="检查间隔"><option value="60">每小时</option><option value="15">每 15 分钟</option><option value="1440">每天</option><option value="10080">每周</option></select><button>开始跟进</button></div></form><p class="small note">Nexo 运行时在本机检查新增和更新，变化会出现在「动态」。不会自动调用云端模型。</p>')
  else if(tab===1)$('#side').innerHTML=board.activity.map(activity).join('')||empty('还没有动态。跟进任务发现变化后会在这里列出。')
  else $('#side').innerHTML='<p class="small">本机个人记忆和原有记录 · '+board.objects.length+' 条</p>'+ (board.objects.map(memory).join('')||empty('可在聊天中告诉 Nexo 需要记住的经验。'))
 }
 async function load(){
  const token=++seq
  const result=await call({action:'dots',query:$('#search').value})
  if(disposed||seq!==token)return
  if(view&&tab===0){
   if(!result.scopes.some(x=>x.mode===view.mode&&x.id===view.id))view=null
   else{
    const fresh=await call({action:'progress',space:result.space,id:view.id,mode:view.mode})
    if(disposed||seq!==token)return
    view=fresh
   }
  }
  board=result;$('#updates').hidden=true;list();side()
 }
 async function perform(fn){
  if(busy||disposed)return
  busy=true;host.setAttribute('aria-busy','true');$('#error').textContent='';$('#notice').textContent=''
  // A write can succeed before the refreshed scope arrives. Do not offer actions on the stale version.
  const enabled=Array.from(dom.querySelectorAll('button:enabled'))
  for(const button of enabled)button.disabled=true
  try{await fn()}catch(e){$('#error').textContent=e.message||String(e)}finally{
   busy=false;host.removeAttribute('aria-busy')
   for(const button of enabled)if(button.isConnected)button.disabled=false
  }
 }
 $('#search').oninput=()=>{
  clearTimeout(delay);seq++;$('#list').textContent='正在查找…'
  delay=setTimeout(()=>load().catch(e=>{$('#list').textContent=e.message||String(e)}),180)
 }
 async function inspect(scope){
  if(!scope)throw Error('请重新选择范围')
  clearTimeout(delay);seq++
  const selected=await call({action:'progress',mode:scope.mode,id:scope.id,space:board.space})
  if(disposed)return
  view=selected;tab=0;side()
  $('#side').scrollTop=0;$('#brief').focus()
 }
 dom.addEventListener('change',async event=>{
  const el=event.target,form=el.form
  if(form?.id!=='note')return
  const field=form.elements
  if(el.name==='kind'||el.name==='relation'){
   $('#plan').hidden=field.kind.value!=='verification'
   $('#evidence').hidden=field.kind.value!=='evidence'
   field.target.hidden=field.relation.value==='about'
   return
  }
  if(el.name==='pin'){
   const item=pins[Number(el.value)]
   $('#originInfo').textContent=el.value?item?.summary||item?.title:''
   return
  }
  if(el.name!=='origin')return
  pins=[];field.pin.required=false;field.pin.hidden=true;field.pin.replaceChildren()
  const selected=el.value,info=$('#originInfo')
  info.textContent=''
  if(!selected)return
  info.textContent='读取本机来源…'
  try{
   if(selected==='library'){
    const {sources}=await call({action:'sources',mode:'literature'})
    if(el.value!==selected||!form.isConnected)return
    el.querySelector('option[value="library"]').remove()
    el.insertAdjacentHTML('beforeend',group('文献集合',sources.map(s=>option('literature:'+s.id,s.title))))
    el.value='';info.textContent=sources.length?'从来源列表选择文献集合':'没有可见的文献集合'
    return
   }
   const mode=selected.split(':')[0],sourceId=selected.slice(mode.length+1)
   const {items}=await call({action:'entries',mode,sourceId})
   if(el.value!==selected||!form.isConnected)return
   pins=items.map(x=>({mode,sourceId,...x}))
   field.pin.innerHTML=option('','选择具体来源')+items.map((x,i)=>option(i,(kinds[x.kind]||'文献')+' · '+x.title)).join('')
   field.pin.hidden=false;field.pin.required=true;info.textContent=items.length?'':'该范围没有可引用的记录'
  }catch(e){if(el.value===selected)info.textContent=e.message||String(e)}
 })
 async function saveNote(data){
  const kind=data.get('kind'),relation=kind==='evidence'?data.get('relation'):'about'
  const target=relation==='about'?view.id:data.get('target')
  const item=view.items.find(x=>x.id===target)
  if(!item)throw Error('目标已变化，请刷新')
  const payload={action:'save',space:board.space,kind,title:data.get('title'),body:data.get('body'),source:data.get('source'),
   links:[{relation,target,recheckVersion:item.revision}]}
  if(kind==='verification')Object.assign(payload,{assignee:data.get('assignee'),due:data.get('due')})
  if(data.get('origin')){
   const pin=data.get('pin')&&pins[Number(data.get('pin'))]
   if(!pin||pin.mode+':'+pin.sourceId!==data.get('origin'))throw Error('请选定一条具体来源，或取消引用')
   payload.attachment={mode:pin.mode,sourceId:pin.sourceId,id:pin.id,kind:pin.kind,fingerprint:pin.fingerprint}
  }
  await call(payload)
  pins=[]
 }
 function editor(m){
  const plan=m.kind==='verification'
  const states={open:plan?'待验证':'待复核',reviewed:plan?'已记录结果':'已复核',disputed:'有争议',retired:'已停用'}
  return '<form class="block" id="correct" data-id="'+escape(m.id)+'"><input name="title" aria-label="摘要" required maxlength="180" value="'+escape(m.title)+'">'+
   '<textarea rows="4" name="body" aria-label="内容" maxlength="6000">'+escape(m.body)+'</textarea>'+
   (plan?'<input name="assignee" aria-label="负责人" maxlength="80" value="'+escape(m.assignee)+'"><input type="date" name="due" aria-label="计划日期" value="'+escape(m.due)+'">'+
   '<textarea name="outcome" aria-label="核查结果" placeholder="核查结果、依据或未能验证的原因" maxlength="1500">'+escape(m.outcome)+'</textarea>':'')+
   '<select name="status" aria-label="状态">'+Object.entries(states).map(([k,v])=>option(k,v,k===m.status)).join('')+'</select>'+
   '<button>保存修订</button></form>'
 }
 dom.addEventListener('submit',event=>{
  event.preventDefault()
  const f=event.target,data=new FormData(f),id=f.dataset.id
  perform(async()=>{
   if(f.id==='progress')return inspect(board.scopes[Number(data.get('scope'))])
   if(f.id==='question'){
    const result=await call({action:'save',space:board.space,kind:'question',projectId:data.get('projectId'),title:data.get('title'),links:[]})
    view={mode:'review',id:result.id}
    $('#notice').textContent='已在个人空间保存研究问题'
   }else if(f.id==='watchProgress'){
    await call({action:'follow',space:board.space,mode:view.mode,query:view.title,progress:true,interval:Number(data.get('every')),
     ...(view.mode==='project'?{sourceId:view.id}:{focus:view.id})})
    $('#notice').textContent='已添加跟进，检查状态见下方'
   }else if(f.id==='note'){
    await saveNote(data)
    $('#notice').textContent='已关联到研究问题'
   }else if(f.id==='watch'){
    const query=data.get('topic').trim()||'*',interval=Number(data.get('every'))
    if(board.tasks.some(t=>t.mode==='conversations'&&t.query===query&&t.interval===interval))throw Error('此跟进任务已存在，可直接恢复或查看。')
    await call({action:'follow',mode:'conversations',space:board.space,interval,query})
   }else if(f.id==='rename')await call({action:'dotManage',operation:'rename',id,title:data.get('title')})
   else if(f.id==='correct'){
    const x=board.objects.find(x=>x.id===id)
    const update=Object.fromEntries(data)
    if(Object.entries(update).every(([k,v])=>v===(x[k]||''))){$('#notice').textContent='内容未变更';return}
    await call({action:'save',space:board.space,id,version:x.version,source:x.source,links:x.links,...update})
    $('#notice').textContent='已保存修订，旧版本可查看'
   }
   await load()
  })
 })
 dom.addEventListener('click',event=>{
  const b=event.target.closest('button[data-op]')
  if(!b)return
  const {op,id}=b.dataset
  perform(async()=>{
   if(op==='refresh')return load()
   if(op==='updates'){tab=1;view=null;return load()}
   if(!board)return
   if(op==='filter'){filter=Number(id);list();return}
   if(op==='tab'){
    tab=Number(id);clearTimeout(delay);seq++
    if(tab===1&&!$('#updates').hidden)return load()
    if(tab===0&&view)return load()
    side();return
   }
   if(op==='open'||op==='retry'){await call({action:'openDot',id,goal:op==='retry'?'重试':''});return}
   const x=board.rows.find(v=>v.id===id),m=board.objects.find(v=>v.id===id),t=board.tasks.find(v=>v.id===id)
   if(op==='collapse'){view=null;side();return}
   if(op==='review')return inspect({mode:'review',id})
   if(op==='showTask')return inspect({mode:t.mode,id:t.focus||t.sourceId})
   if(op==='showScope')return inspect(board.activity.find(e=>e.id===id)?.scope)
   if(op==='watchChat'){
    const suggested=board.candidates.find(v=>v.id===id)
    if(!suggested)throw Error('请刷新对话')
    await call({action:'follow',mode:'conversations',space:board.space,chatId:id,interval:suggested.interval})
   }
   if(op==='unfollow'){b.closest('.item').innerHTML='<p>停止检查并保留原始记录和历史动态？</p>'+button('removeWatch','确认撤销',id)+button('refresh','取消');return}
   if(op==='removeWatch')await call({action:'unfollow',space:board.space,id,version:t.version,confirm:true})
   if(op==='rename'){
    const parent=b.closest('.item')
    parent.innerHTML='<form id="rename" data-id="'+escape(id)+'"><input required name="title" maxlength="100" aria-label="对话标题" value="'+escape(x.title)+'"><button>保存</button>'+button('refresh','取消')+'</form>'
    parent.querySelector('input').select();return
   }
   if(op==='recheck'||op==='confirmRecheck'){
    const [itemId,index]=id.split(':'),entry=board.objects.find(x=>x.id===itemId)
    const link=view.items.find(x=>x.id===itemId)?.rechecks?.[Number(index)]
    if(!entry||!link)throw Error('记录已经变化，请刷新。')
    if(op==='recheck'){
     b.closest('details').querySelector('.detail').innerHTML='<p>已核对证据仍适用于「'+escape(link.title)+'」v'+link.version+'？原始来源和历史版本会保留。</p>'+button('confirmRecheck','确认仍适用',id)+button('refresh','取消')
     return
    }
    await call({action:'recheck',space:board.space,id:itemId,version:entry.version,target:link.target,targetVersion:link.version,confirm:true})
    $('#notice').textContent='已记录本次复核'
   }
   if(op==='edit'){b.closest('details').querySelector('.detail').innerHTML=editor(m);return}
   if(op==='inspect'){
    const r=await call({action:'inspect',space:board.space,id})
    const label=({matched:'来源版本一致',changed:'来源已更新，原记录保留',missing:'未找到原记录'})[r.status]
    b.closest('details').querySelector('.detail').innerHTML='<p>'+escape(label)+'</p>'+
     (r.item?'<small>记录时</small><p>'+escape(m.origin.summary||m.origin.title)+'</p>':'')+
     (r.status==='changed'?'<small>当前来源</small><p>'+escape(r.item.summary||r.item.title)+'</p>':'')
    return
   }
   if(op==='history'){
    const r=await call({action:'history',space:board.space,id})
    b.closest('details').querySelector('.detail').innerHTML=r.versions.map(v=>'<p>v'+v.version+' · '+escape(v.title)+'<br>'+escape([v.body,v.assignee,v.due,v.outcome].filter(Boolean).join(' · '))+'</p>').join('');return
   }
   if(op==='forget'){b.closest('details').querySelector('.detail').innerHTML='<p>删除这条记忆及其全部版本？原对话保留。</p>'+button('confirm','确认删除',id,'warn')+button('refresh','取消');return}
   if(op==='confirm')await call({action:'forget',space:board.space,id,confirm:true,version:m.version})
   if(op==='pin')await call({action:'dotManage',operation:'pin',id,pinned:!x.pinned})
   if(['toggle','run','seen'].includes(op))await call({action:op,space:board.space,id,...(t?{version:t.version}:{})})
   await load()
  })
 })
 await perform(load)
 // Chat commands may create questions or watches without closing this panel.
 // Do not let a late reload replace a draft or a correction under review.
 const changed=()=>{
  if(disposed||busy)return
  if(dom.querySelector('details[open] form, form#rename, [data-op=removeWatch], [data-op=confirm]')){
   $('#notice').textContent='对话已更新，完成编辑后可刷新查看。'
   return
  }
  void perform(load)
 }
 root.addEventListener('nexo:local-update',changed)
 // Signal changes without replacing open forms, keyboard focus or draft text.
 const poll=setInterval(async()=>{
  if(disposed||!host.isConnected){clearInterval(poll);return}
  if(busy||!board||document.hidden)return
  const token=seq
  try{
   const {count,latest}=await call({action:'dotCount'})
   if(!disposed&&seq===token&&!busy)$('#updates').hidden=!count||latest<=(board.activity.find(e=>!e.seen)?.time||0)
  }catch{/* The foreground refresh still reports actionable errors. */}
 },30000)
 return ()=>{disposed=true;root.removeEventListener('nexo:local-update',changed);clearTimeout(delay);clearInterval(poll)}
}
