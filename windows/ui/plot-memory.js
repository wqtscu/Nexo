import {$,esc,button,call,modal,on,safe,toast} from './shell.js'

const status=x=>x.state==='draft'?'自动记录':'已确认'
const labels={font_pt:'字号',font_family:'字体',line_pt:'线宽',marker:'点标记',marker_pt:'点大小',palette_colors:'配色',legend_font_pt:'图例字号',grid:'网格',show_top:'上边框',show_right:'右边框',grid_alpha:'网格透明度'}
const preference=p=>(labels[p.key]||p.key)+' · “'+p.quote+'”'
const note=t=>'<p class="meta">'+esc(t)+'</p>'
export function localMemoryRequest(text,session){
 if(!session||session.marketAgent)return false
 return !!(session.artifact||session.datasets?.length)&&
  /^(就这样吧?|就用这版|这版可以了?|满意了?|(?:请)?记住(?:当前图|这张图|这个图|这份数据)?的?(?:风格|样式|配色|数据读法|读取方式|处理方式|读取和处理方式)|(?:按|用)(?:上次|之前)?记住的(?:方式|方法)(?:画图|处理))[。！!]?$/u.test(text)
}
export async function plotMemory({getSession,getSettings,ensure,accept}){
 const record=async()=>{
  const s=getSession()||await ensure()
  if(s.agentPermission==='read_only')throw Error('当前聊天为只读分析')
  return s
 }
 const catalog=await call('plotSkills')
 const session=getSession()
 const p=modal('绘图记忆与 Skills','<div class="pm" id="plotMemory"><p class="meta">图形风格和数据读法保存在这台电脑上。对当前图说「就这样」可确认偏好。</p><div class="actions">'+
  button('pmStyle','记住当前图风格','chart')+button('pmData','记住数据读法','db')+button('pmDraft','整理 Skill','layers')+
  '</div><div id="pmContent"></div></div>')
 const panel=$('#plotMemory',p),body=$('#pmContent',p)
 const readonly=session?.agentPermission==='read_only'
 const reload=async notice=>{
  if(!panel.isConnected||!p.open)return
  const next=await plotMemory({getSession,getSettings,ensure,accept})
  if(notice)next?.querySelector('#pmContent')?.prepend(Object.assign(document.createElement('p'),{className:'pmNotice',textContent:notice}))
 }
 const task=fn=>safe(async()=>{
  if(!p.open||!panel.isConnected||panel.inert)return
  if(getSession()?.id!==session?.id)throw Error('已切换聊天，请重新打开')
  panel.inert=true
  $('.error',p).textContent=''
  try{await fn()}finally{panel.inert=false}
 })
 const end=async s=>{await accept(s);if(panel.isConnected&&p.open)p.close()}
 if(readonly)body.innerHTML=note('当前聊天为只读分析。')
 const busy=$('#pmDraft',p)
 $('#pmStyle',p).disabled=readonly||!session?.artifact
 $('#pmData',p).disabled=readonly||!session?.datasets?.length
 busy.disabled=readonly||!session?.artifact
 $('#pmStyle',p).onclick=task(async()=>{
  const result=await call('rememberFigureStyle',{id:session.id,figureId:session.activeFigureId})
  await reload('已确认'+result.label+'的默认风格')
 })
 $('#pmData',p).onclick=task(async()=>{
  const d=await call('rememberDataWorkflow',{id:session.id,figureId:session.activeFigureId})
  await reload(d.hasProcessing?'已记住数据读法和处理方式':'已记住数据读法，未保存处理规则')
 })
 busy.onclick=task(async()=>{
  if(getSettings().networkMode!=='cloud')throw Error('整理 Skill 需要联网。已保存的 Skill 可以在本地管理。')
  if(!confirm('将当前图的类型、外观和最近最多十条相关用户指令发给所选模型，用于整理方法。是否继续？'))return
  busy.textContent='正在整理…'
  try{
   const draft=await call('draftPlotSkill',{id:session.id,confirmed:true})
   if(panel.isConnected&&p.open)edit(draft)
  }finally{busy.textContent='整理 Skill'}
 })
 function edit(item){
  const section=document.createElement('form')
  panel.replaceChildren(section)
  section.innerHTML='<label class="group">Skill 名称<input class="field" id="pmName" maxlength="80" required></label>'+
   '<label class="group">适用场景<textarea class="field" id="pmDesc" maxlength="400" rows="2" required></textarea></label>'+
   note(item.appliesTo.join(' · '))+'<label class="group">操作方法，每行一条，最多 8 条<textarea class="field" id="pmSteps" required rows="6"></textarea></label>'+
   (item.preferences?.length?'<label><input type="checkbox" id="pmRemember">同时记住以下长期偏好</label>'+item.preferences.map(x=>note(preference(x))).join(''):'')+
   '<div class="actions">'+button('pmBack','返回')+'<button type="submit" class="btn primary" id="pmSave">保存并启用</button></div>'
  $('#pmName',section).value=item.name
  $('#pmDesc',section).value=item.description
  $('#pmSteps',section).value=item.steps.join('\n')
  on('#pmBack',()=>reload(),section)
  section.onsubmit=safe(async e=>{
   e.preventDefault()
   const skill={...item,name:$('#pmName',section).value.trim(),description:$('#pmDesc',section).value.trim(),
    steps:$('#pmSteps',section).value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)}
   if(!skill.steps.length||skill.steps.length>8||skill.steps.some(x=>x.length>320))throw Error('请填写 1 到 8 条方法，每条最多 320 字')
   const rememberPreferences=!!$('#pmRemember',section)?.checked
   if(section.inert)return
   section.inert=true
   try{
    const {id}=await record()
    const result=await call('savePlotSkill',{id,skillId:item.id,draftId:item.draftId,skill,rememberPreferences})
    await end(result.session);toast('已在当前聊天启用 '+result.skill.name)
   }finally{section.inert=false}
  })
 }
 const group=(label,items,draw)=>{
  if(!items?.length)return
  body.append(Object.assign(document.createElement('h3'),{textContent:label}))
  for(const x of items){
   const row=document.createElement('div');row.className='pmRow'
   const add=(label,fn,style='')=>{
    const b=document.createElement('button');b.type='button';b.className='btn '+style;b.textContent=label;b.disabled=readonly;b.onclick=task(fn);row.append(b)
   }
   const text=(title,details)=>{row.innerHTML='<div><strong>'+esc(title)+'</strong>'+(details?note(details):'')+'</div>'}
   draw(x,text,add);body.append(row)
  }
 }
 const forget=(add,method,args,question)=>add('忘记',async()=>{
  if(confirm(question)){await call(method,args);await reload('已移除这条记忆')}
 })
 group('绘图 Skills',catalog.items,(x,text,add)=>{
  const active=session?.activeSkillId===x.id
  text((active?'正在使用 · ':'')+x.name,x.description)
  add(active?'停用':'使用',async()=>{
   const {id}=await record()
   await end(await call('activatePlotSkill',{id,skillId:active?null:x.id}))
  },active?'':'primary')
  add('编辑',()=>edit(x))
  add('删除',async()=>{
   if(!confirm('删除「'+x.name+'」及其关联偏好？已绘制的图形会保留。'))return
   await call('deletePlotSkill',{skillId:x.id})
   if(active)await accept(await call('activatePlotSkill',{id:session.id,skillId:null}))
   await reload('已删除 Skill')
  },'danger')
 })
 group('图形风格',catalog.styleMemories,(x,text,add)=>{
  text(x.label,[status(x),x.sourceTitle].filter(Boolean).join(' · '))
  forget(add,'forgetFigureStyle',{kind:x.kind},'移除「'+x.label+'」的默认风格？原图和参考图库将保留。')
 })
 group('数据读法',catalog.dataMemories,(x,text,add)=>{
  text(x.name,[status(x),x.sheet,x.hasProcessing?'含处理方式':'仅读取方式'].filter(Boolean).join(' · '))
  forget(add,'forgetDataWorkflow',{memoryId:x.id},'移除「'+x.name+'」的读取和处理记忆？原始数据将保留。')
 })
 group('长期偏好',catalog.preferences,(x,text,add)=>{
  text(preference(x),x.appliesTo?.join(' · '))
  forget(add,'forgetPlotPreference',{key:x.key},'移除所有图型的「'+(labels[x.key]||x.key)+'」长期偏好？')
 })
 if(!catalog.items.length)body.insertAdjacentHTML('beforeend',note('调整好一张图后，可以将操作步骤整理成 Skill，下次绘图时直接选用。'))
 return panel
}
