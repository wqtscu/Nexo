import {$,esc,icon,button,call,on,modal} from './shell.js'
const phases={running:'执行中',planning:'正在分派任务',executing:'执行中',synthesis:'正在汇总',completed:'已完成',failed:'失败',cancelled:'已取消',blocked:'前序未完成',pending:'等待执行',interrupted:'已中断',incomplete:'部分完成',skipped:'已跳过'}
const status=key=>esc(phases[key]||key)
const option=(id,name,selected)=>'<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(name)+'</option>'
const template=[
 {id:'literature',name:'文献检索',instructions:'检索相关研究，列出关键条件、方法及原文依据。',dependsOn:[]},
 {id:'analysis',name:'数据分析',instructions:'检查实验记录与数据，列出计算方法、单位和不确定性。',dependsOn:[]},
 {id:'review',name:'独立复核',instructions:'核对前序结果与原始依据，指出不一致的条件和需要进一步验证的判断。',dependsOn:['literature','analysis']}
]
function reaches(id,goal,nodes,seen=new Set()){
 if(id===goal)return true
 if(seen.has(id))return false
 seen.add(id)
 return nodes.find(x=>x.id===id)?.dependsOn.some(dep=>reaches(dep,goal,nodes,seen))||false
}
export async function configureTeam(session,settings,commit){
 const config=session.teamConfig||{}
 const models=settings.modelOptions.models.filter(x=>!x.unavailable&&x.nativeTools!==false)
 if(!models.length)throw Error('当前账户没有可用的团队模型')
 const installed=(await call('marketList')).items.filter(item=>item.installed)
 const fallback=models.some(x=>x.id===settings.model)?settings.model:models[0].id
 const modelList=id=>(models.some(m=>m.id===id)?'':option(id,'已失效 · '+id,id))+models.map(m=>option(m.id,m.title,id)).join('')
 const editor=modal('协作团队',
  '<p class="subtle">勾选各角色需要等待的前序结果。没有前序的角色可以独立工作。执行任务时每个角色会使用模型额度。</p>'+
  '<label class="team-manager">总指挥模型<select class="field" id="leader">'+modelList(config.commanderModel||fallback)+'</select></label>'+
  '<details id="team-ai"><summary>用自然语言调整分工</summary><textarea id="brief" rows="2" maxlength="6000" class="field" placeholder="例如，让文献检索和数据分析并行，交给独立复核汇总"></textarea>'+
  '<p class="subtle">发送分工描述、当前配置、可用模型与已安装工具信息。仅生成草稿，保存后生效。</p>'+button('suggestTeam','发送并生成草稿')+'</details>'+
  '<div id="members"></div><details id="teamPreview"><summary>预览分工</summary><ol></ol></details><div class="actions">'+button('moreRole','添加角色','plus')+'<span class="spacer"></span>'+button('disable','关闭团队')+button('enable','保存并启用',null,'primary')+'</div>')
 const wrap=$('#members'),lead=$('#leader')
 let nodes=structuredClone(config.nodes?.length?config.nodes:template)
 function arrange(){
  wrap.replaceChildren()
  for(const node of nodes){
   node.model ||= fallback
   node.dependsOn ||= []
   const field=document.createElement('section')
   field.className='team-role'
   const selected=installed.find(t=>[t.ref.id,t.ref.digest].includes(node.toolId))
   const tool=selected?.ref.digest||node.toolId||''
   field.innerHTML='<div class="row"><input class="field" aria-label="角色名" maxlength="160" value="'+esc(node.name)+'"><select class="field" aria-label="角色模型">'+modelList(node.model)+'</select>'+
     '<button type="button" class="square" title="移除角色" aria-label="移除角色">'+icon('close')+'</button></div><textarea class="field" aria-label="职责" maxlength="8000" rows="2"></textarea>'+
     '<label class="team-tool">工具<select class="field" aria-label="指定工具">'+option('','自主选择',tool)+(tool&&!selected?option(tool,'失效的版本，请重新选择',tool):'')+
     installed.map(t=>option(t.ref.digest,t.title+' · '+t.ref.version,tool)).join('')+'</select></label><div class="team-parents"></div>'
   $('input',field).oninput=e=>{
    node.name=e.target.value
    for(const item of wrap.querySelectorAll('[data-parent]'))if(item.dataset.parent===node.id)item.textContent=node.name||'未命名角色'
   }
   $('select',field).onchange=e=>node.model=e.target.value
   $('textarea',field).value=node.instructions||''
   $('textarea',field).oninput=e=>node.instructions=e.target.value
   $('.team-tool select',field).onchange=e=>{if(e.target.value)node.toolId=e.target.value;else delete node.toolId}
   on('button',()=>{nodes=nodes.filter(x=>x!==node);for(const item of nodes)item.dependsOn=item.dependsOn.filter(x=>x!==node.id);arrange()},field)
   wrap.append(field)
  }
  dependencies();previewRoles();$('#moreRole').disabled=nodes.length>=16;$('#enable').disabled=!nodes.length
 }
 function dependencies(){
  nodes.forEach((node,index)=>{
   const area=$('.team-parents',wrap.children[index])
   area.replaceChildren()
   if(nodes.length<=1)return
   area.append(document.createTextNode('等待'))
   for(const other of nodes.filter(x=>x!==node)){
    const label=document.createElement('label'),box=document.createElement('input'),title=document.createElement('span')
    box.type='checkbox';box.checked=node.dependsOn.includes(other.id)
    box.disabled=!box.checked&&reaches(other.id,node.id,nodes)
    if(box.disabled)label.title='会形成循环依赖'
    title.textContent=other.name||'未命名角色';title.dataset.parent=other.id
    box.onchange=()=>{
     node.dependsOn=box.checked?[...node.dependsOn,other.id]:node.dependsOn.filter(id=>id!==other.id)
     dependencies()
    }
    label.append(box,title);area.append(label)
   }
  })
 }
 const preview=$('#teamPreview',editor)
 function previewRoles(){
  if(!preview.open)return
  const plan=$('ol',preview),done=new Set()
  plan.replaceChildren()
  while(done.size<nodes.length){
   const batch=nodes.filter(node=>!done.has(node.id)&&node.dependsOn.every(id=>done.has(id)))
   if(!batch.length){plan.textContent='请核对缺失或循环的依赖。';return}
   const line=document.createElement('li')
   line.textContent=batch.map(node=>node.name+' · '+(models.find(m=>m.id===node.model)?.title||node.model)).join('  /  ')
   plan.append(line);batch.forEach(node=>done.add(node.id))
  }
 }
 preview.ontoggle=previewRoles
 wrap.addEventListener('input',previewRoles)
 wrap.addEventListener('change',previewRoles)
 const value=enabled=>({enabled,commanderModel:lead.value,nodes})
 on('#moreRole',()=>{if(nodes.length<16){nodes.push({id:'a'+crypto.randomUUID(),name:'研究员',instructions:'',model:lead.value,dependsOn:[]});arrange();wrap.lastElementChild.querySelector('input').select()}})
 async function save(enabled){
  const result=await call('teamConfigure',{id:session.id,config:value(enabled)})
  commit(result)
  if(editor.open&&wrap.isConnected)editor.close()
 }
 on('#enable',()=>save(true))
 on('#disable',()=>save(false))
 on('#suggestTeam',async()=>{
  if(settings.networkMode!=='cloud')throw Error('当前为本地模式，可以手动编辑和保存分工。')
  const text=$('#brief').value.trim(),send=$('#suggestTeam')
  if(!text)throw Error('请先描述团队的职责与依赖')
  const initial=JSON.stringify(value(true))
  send.disabled=true
  try{
   const result=await call('teamSuggestConfig',{id:session.id,text,config:value(true),confirmed:true})
   if(!editor.open||!wrap.isConnected)return
   if(initial!==JSON.stringify(value(true)))throw Error('分工已手动修改，保留当前草稿。')
   nodes=result.config.nodes;lead.value=result.config.commanderModel;arrange()
  }finally{send.disabled=false}
 })
 arrange()
}

export function renderTeamRun(el,run){
 if(!run?.nodes?.length)return
 const done=run.nodes.filter(n=>n.status==='completed').length
 const names=new Map(run.nodes.map(n=>[n.id,n.name]))
 const expanded=el.querySelector('details')?.open??false
 const children=new Set(Array.from(el.querySelectorAll('details[data-role][open]'),x=>x.dataset.role))
 const phase=run.status==='running'?run.phase:run.status
 el.innerHTML='<details class="team-report" '+(expanded?'open':'')+'><summary>团队 · '+status(phase)+'　'+done+' / '+run.nodes.length+'</summary><small>总指挥 · '+esc(run.commanderModel)+'</small>'+
  run.nodes.map(n=>'<details data-role="'+esc(n.id)+'" '+(children.has(n.id)?'open':'')+'><summary>'+esc(n.name)+' · '+status(n.status)+'</summary><small>'+esc(n.model)+(n.dependsOn?.length?' · 依赖 '+n.dependsOn.map(id=>esc(names.get(id)||id)).join('、'):'')+'</small><p>'+esc(n.assignment||n.instructions)+'</p><p>'+esc(n.error||n.output||'')+'</p></details>').join('')+'</details>'
}
