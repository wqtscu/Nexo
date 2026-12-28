import {t} from './locale.js'

const shortcutsByKey=new Map(Object.entries({
 n:'new',b:'sidebar',j:'sidebar',k:'reference',o:'open',',':'preferences',
 1:'chat',2:'literature',3:'notebook',4:'market'
}))
const shiftedKeys=new Map(Object.entries({
 f:'search',t:'plot',e:'export',Digit1:'compact',Digit2:'standard',Digit3:'wide'
}))

export function desktopShortcut(event){
 if(event.defaultPrevented||event.isComposing||event.keyCode===229||
    !event.ctrlKey||event.altKey||event.metaKey)return
 const key=event.key.toLowerCase()
 if(!event.shiftKey)return shortcutsByKey.get(key)
 // Some Windows input services send a shifted symbol and an empty code.
 // Only use the virtual key when no physical key was supplied.
 let code=event.code
 if(!code||code==='Unidentified'){
  if(event.keyCode>=49&&event.keyCode<=51)code='Digit'+(event.keyCode-48)
  else if(/^[123]$/.test(key))code='Digit'+key
 }
 return shiftedKeys.get(code)||shiftedKeys.get(key)
}

// EmptyConversationView.swift and ResearchHandoffEditor.swift share these localized templates.
export const shortcuts=[
 ['attach','添加文件…',null,'clip'],['references','引用工作区对象',null,'file'],
 ['compare','对比实验','对比这些实验，先检查条件是否可比，再找出最值得复测的差异。','layers'],
 ['literature','核对文献','在关联文献中核对这个判断，列出支持和反对的证据，标明原文页码。','book'],
 ['tool','创建分析工具','帮我创建一个可复用的分析工具，用附件验证并运行。需要分析的是','settings'],
 ['chart','绘制图表','用选中的数据绘图，标出单位和关键差异。横轴和纵轴分别是','chart']
]
export function matchShortcuts(text,available){
 if(!/^\/\p{L}{0,19}$/u.test(text))return []
 const q=text.slice(1).toLocaleLowerCase()
 return shortcuts.filter(([id,name])=>(id!=='references'||available)&&
  (id.startsWith(q)||t(name).toLocaleLowerCase().includes(q)))
}
export function availableModels(settings,needsVision=false){
 const {models}=settings.modelOptions,active=models.find(m=>m.id===settings.model)
 const managed=settings.commercial?.channel==='managed'
 return models.filter(m=>!m.unavailable&&(!needsVision||m.vision!==false)&&
  (active?.provider==='chatgpt'?m.provider==='chatgpt':managed?settings.commercial.modelIDs.includes(m.id):m.provider!=='chatgpt'))
}
export function groupChats(rows,projects){
 const chats=new Map(projects.map(p=>[p.id,[]])),roots=new Map()
 for(const p of projects)for(const f of p.folders||[])roots.set(f.id,p.id)
 const pinned=[],recent=[]
 const projectID=s=>s?.researchProjectId||roots.get(s?.projectRootId)
 for(const s of rows)(s.pinned?pinned:chats.get(projectID(s))||recent).push(s)
 return {pinned,recent,chats,projectID}
}
export function previewRows(rows,count,selected){
 const top=rows.slice(0,count),current=rows.slice(count).find(r=>r.id===selected)
 return current?[...top,current]:top
}
// Match the scope checks in NotebookWorkflow.swift. Task text contains version locators only.
export function taskMatches(task,current){
 const scope=current?.scope
 return !!(current?.active&&scope&&task.id&&
  (scope.kind===task.kind&&scope.id===task.id||
   task.kind==='collection'&&scope.kind==='project'&&current.collectionIds?.includes(task.id)))
}
export function codexTask(id,source){
 if(!id)return
 const {record,dataset,offset,count,from,to,relationship}=source
 let reference,heading,description,title,kind='project'
 const plan='需要复测计划时，请用 save_record_draft 提交待审核草稿，把实际查阅的版本、指纹和页码写入 sources。计划确认留在 Nexo。'
 if(record?.id&&Number.isSafeInteger(record.revision)&&record.revision>0){
  reference={project_id:id,record_id:record.id,revision:record.revision}
  title=record.payload?.name+' · v'+record.revision
  heading='请在 Nexo MCP 核对这条实验记录的已保存版本。'
  description='先用 get_context 核对授权项目的 ID，再把 record_id 和 revision 传给 read_record。若含 draftSources，以此记录 ID 为 draft_id 核对所引原始数据和 PDF 原页。找不到对应版本时请说明。区分观察、疑点和下一步。'+plan
 }else if(dataset?.id&&Number.isSafeInteger(dataset.revision)&&dataset.revision>0&&/^[a-f0-9]{64}$/.test(dataset.sha256)){
  reference={project_id:id,dataset_id:dataset.id,revision:dataset.revision,sha256:dataset.sha256}
  title=dataset.title+' · v'+dataset.revision
  const rows=Number.isSafeInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>0&&count<=20?
   '当前显示第 '+(offset+1)+'–'+(offset+count)+' 行。可用 offset='+offset+' 和 limit='+count+' 核对。':''
  heading='请在 Nexo MCP 复核这个版本的数据集。'
  description='先用 get_context 核对授权项目 ID。将 dataset_id、revision 和 sha256 传给 preview_dataset，再用相同版本和 fields 调用 summarize_dataset。版本或指纹不符时停止并提示重新复制。'+rows+'说明原始列、单位、缺失值、非数值、数据行数、独立实验单元和缺少的实验条件。'+plan
 }else if(from?.id&&to?.id&&from.id!==to.id&&(from.indexRevision||to.indexRevision)&&
           (relationship==='direct'||relationship==='shared'&&from.indexRevision&&to.indexRevision)){
  const paper=item=>({document_id:item.id,index_revision:item.indexRevision||''})
  kind='collection';reference={collection_id:id,first:paper(from),second:paper(to),mode:relationship}
  title=from.title+' / '+to.title
  heading='请在 Nexo MCP 复核我从关系图选中的两篇论文。'
  description='先用 get_context 核对 collection_id，再把 JSON 传给 read_paper_relation。核实引用方向、共同参考及物理 PDF 页码。按 document_id 调用 search_papers，按匹配的 index_revision 与页码调用 read_paper_page。索引变化时请提示重新复制，缺少正文或条件不可比时请注明。'
 }else return
 return {kind,id,title,prompt:heading+'\n'+JSON.stringify(reference)+'\n\n'+description}
}
export const modes=[
 ['整理交接','接手的人最需要弄清什么？','请为接手人整理研究交接。说明已做的决定、当时的理由、失败的尝试和下一项验证。'],
 ['假设复核','想检验哪个假设？','请复核假设。分别列出支持证据、反例和替代解释，给出能区分它们的验证方法和判断标准。'],
 ['工艺复盘','哪一步工艺或哪批样品发生了变化？','请按批次复盘工艺。核对条件、异常、调整和结果，区分研发与量产，指出不能直接外推的条件。']
]
export const fields=['研究或工艺问题','为什么选择这个条件','异常与调整','证据或批次','适用边界和下一步']
export function handoffScope(s,projects){
 const id=s.researchProjectId
 const whole=id&&!s.teamConfig?.enabled&&!Object.keys(s.databaseContext||{}).length&&
  !Object.keys(s.experimentContext||{}).length&&!s.labRecords?.records?.length
 const p=whole&&projects.find(item=>item.id===id&&!item.archived)
 return {id,name:p?.name||p?.title}
}
export function recordChoices(items){
 return items.filter(x=>x.kind==='record'&&x.id&&x.fingerprint&&Number.isInteger(x.version)&&x.version>0)
  .map(({id,title,version,fingerprint,summary})=>({id,title:String(title||'').replace(/[\r\n]+/g,' '),version,fingerprint,summary}))
}
export const cite=r=>r.title+' · v'+r.version+' · '+r.id
export function verifyRecords(selected,items){
 const current=new Map(items.map(r=>[r.id,r]))
 return selected.every(r=>Object.keys(r).every(key=>r[key]===current.get(r.id)?.[key]))
}
export function composeHandoff(mode,values,project,records){
 if(!values[0]?.trim()||!modes[mode]||records.length&&!project)throw Error(t('聊天或草稿已变更，请重新打开研究交接。'))
 const sections=[t(modes[mode][2])]
 if(project){
  sections.push(t('项目')+' · '+project,records.length?
   t('仅核对以下记录。版本不符时请标为待复核。')+'\n'+records.map(r=>'• '+cite(r)).join('\n'):
   t('只查当前项目有权访问的本地实验记录，核对相关条件和批次。'))
 }else sections.push(t('仅使用本次对话和已选资料。'))
 fields.forEach((label,i)=>{if(values[i]?.trim())sections.push(t(label)+'\n'+values[i])})
 sections.push(t('只把有出处的观察写作事实，标明来源和版本。分开列出假设和证据缺口。不查文献，不联网搜索。仅作分析，不写入档案，不执行设备操作。'))
 return sections.join('\n\n')
}
