import {t as uiText} from './locale.js'
// This panel never accepts a filesystem path. The native picker grants the
// scope and every import is resolved by the host using that folder's ID.
import {previewProjectFile} from './projects.js'
const array=v=>Array.isArray(v)?v:[]
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase()
const eligible=r=>r?.state==='confirmed' && r.payload.status!=='archived' && r.payload.entryType!=='protocol'
const linked=d=>[...array(d.linkedRecords),...array(d.folderRecords)]
const present=(text,term)=>{
  const source=normalize(text),target=normalize(term)
  if (!target) return false
  let from=0,i
  while ((i=source.indexOf(target,from))>=0) {
    if (!/[a-z0-9]/i.test(source[i-1]||'') && !/[a-z0-9]/i.test(source[i+target.length]||'')) return true
    from=i+1
  }
  return false
}

export function notebookFolders({project,projectName,categories,records,datasets,folders,page,call,button,field,choice,checkbox,
  on,element,work,alive,dirty,join,recordLabel,trigger,refresh,toast,filter}) {
  const sheet=element('section','nb-folders')
  const header=element('div','nb-row'), tabs=element('div','nb-row nb-folder-tabs')
  const body=element('div','nb-folder-panel')
  const hint=s=>element('p','nb-hint',s)
  const line=(...nodes)=>{const row=element('div','nb-row');row.append(...nodes);return row}
  const note=s=>element('strong','',s)
  const gap=()=>element('div','nb-space')
  const label=(title,child)=>{
    const block=element('section','nb-folder-block')
    block.append(element('h3','',title),child)
    return block
  }
  const recordMap=new Map(records.map(r=>[r.id,r]))
  const dataMap=new Map(datasets.map(d=>[d.id,d]))
  let active=true, ticket=0
  const valid=()=>active&&alive()
  const close=()=>{active=false;sheet.remove();trigger.focus()}
  const finish=async message=>{
    if (!valid()) return
    close()
    await refresh()
    toast(message)
  }
  const pending=id=>dirty(id)||!eligible(recordMap.get(id))
  const checkVersions=async ids=>{
    const state=await call('notebookState',{project_id:project})
    for(const id of ids) {
      const row=state.records.find(r=>r.id===id)
      if (!eligible(row)||pending(id)||row.revision!==recordMap.get(id)?.revision)
        throw Error('关联的实验版本或审核状态已改变。请重新打开数据库核对。')
    }
  }
  function classify() {
    const name=field('新记录文件夹名称')
    name.maxLength=100
    const add=button('创建文件夹',()=>work(async()=>{
      const value=name.value.trim()
      if (!valid() || !value) return
      if (/[\\/]/u.test(value)||['.','..','*'].includes(value)) throw Error('请使用分类名称，不能填写路径。')
      if (categories.some(n=>normalize(n)===normalize(value))) throw Error('已有同名记录文件夹。')
      await call('notebookFolderCreate',{project_id:project,name:value})
      await finish('记录文件夹已创建，在记录编辑栏选择分类后保存。')
    }),'btn primary')
    on(name,'keydown',e=>{if (e.key==='Enter'&&!e.isComposing) {e.preventDefault();add.click()}})
    const list=element('div','nb-folder-block')
    for (const value of ['',...categories]) {
      const count=records.filter(r=>(r.payload.folder||'')===value).length
      list.append(line(note(value||'未分类'),hint(count+' 条记录'),gap(),
        button('查看记录',()=>{close();filter(value)})))
    }
    body.append(hint('仅整理本项目的实验记录，不会创建或移动磁盘文件。'),line(name,add),list)
  }
  function associations() {
    if (!folders.length) {
      body.append(hint('尚无数据目录。导入数据时填写目录名称，或从已授权的项目目录勾选文件。'))
      return
    }
    const menu=choice('选择归档目录',folders.map(f=>[f.id,join([f.title,f.members.length+' 个文件','v'+f.revision])]))
    menu.value=folders[0].id
    const part=element('div','nb-folder-panel')
    function show() {
      part.replaceChildren()
      const folder=folders.find(f=>f.id===menu.value)
      const before=new Set(folder.linkedRecords.map(r=>r.id)), next=new Set(before)
      const files=element('div','nb-folder-block')
      for (const m of folder.members) files.append(line(element('span','',m.relative),gap(),
        hint('v'+m.revision+(dataMap.get(m.id)?.revision===m.revision?'':' · 版本已变更'))))
      part.append(label('目录成员',files))
      if (folder.incomplete || folder.members.some(m=>dataMap.get(m.id)?.revision!==m.revision) ||
          !folder.members.length || [...before].some(pending)) {
        part.append(hint('存在不可用的成员、待保存或已归档的关联。请先核对记录和数据版本，现有关联保持不变。'))
        return
      }
      const choices=element('div','nb-folder-block'), review=element('div','nb-folder-review')
      const preview=button('预览关联变化',()=>{
        const changes=[]
        for(const r of records) if (before.has(r.id)!==next.has(r.id))
          changes.push((next.has(r.id)?'新增 · ':'解除 · ')+recordLabel(r))
        const commit=button('确认目录关联',()=>work(async()=>{
          if (!valid() || !review.contains(commit)) return
          await checkVersions(new Set([...before,...next]))
          if (!valid()) return
          await call('notebookDatabaseFolderLinks',{project_id:project,folder_id:folder.id,
            expected_revision:folder.revision,record_ids:[...next].sort()})
          await finish('目录关联已更新。各文件的直接关联保持不变。')
        }),'btn primary')
        review.replaceChildren(note('影响「'+folder.title+'」中的 '+folder.members.length+' 个文件'),
          ...changes.map(s=>element('p','',s)),hint('仅更改目录级关联。以后新归入此目录的文件也会继承关联。'),line(commit))
      })
      const update=()=>{
        review.replaceChildren()
        preview.disabled=next.size>100||next.size===before.size&&[...next].every(id=>before.has(id))
      }
      for(const r of records.filter(eligible)) {
        const row=checkbox(join([recordLabel(r),dirty(r.id)&&'未保存']),before.has(r.id),checked=>{
          if (checked) next.add(r.id);else next.delete(r.id)
          update()
        })
        row.children[0].disabled=dirty(r.id)
        choices.append(row)
      }
      if(!choices.children.length) choices.append(hint('请先新建并保存实验记录。'))
      part.append(label('关联实验记录',choices),line(preview),review)
      update()
    }
    body.append(menu,part)
    on(menu,'change',show)
    show()
  }
  async function importFolder(request) {
    const {projects}=await call('folderProjects')
    if (!valid() || request!==ticket) return
    const current=projects.find(p=>p.id===project)
    if (!current || current.archived) {body.append(hint('请先打开当前研究项目。'));return}
    if (!current.folders.length) {
      const grant=button('选择项目文件夹…',()=>work(async()=>{
        if (!valid()) return
        const result=await call('projectOpen',{projectId:project,activate:false})
        if (valid()&&!result.canceled) {body.replaceChildren();await importFolder(request)}
      }))
      body.append(hint('授权后本项目的 Agent 可读取所选目录内支持的研究文件。请只选当前项目所需目录。授权不会导入数据。'),line(grant))
      return
    }
    const roots=choice('已授权目录',current.folders.map(f=>[f.id,f.name]))
    roots.value=current.folders[0].id
    const input=field('筛选目录文件','search'), part=element('div','nb-folder-panel')
    let sequence=0
    async function load(offset=0) {
      const turn=++sequence, root=current.folders.find(f=>f.id===roots.value)
      part.replaceChildren(hint('正在读取授权目录…'))
      let data
      try{data=await call('projectFolderFiles',{projectId:project,folderId:root.id,query:input.value.trim(),offset})}
      catch{
        if(valid()&&request===ticket&&turn===sequence)part.replaceChildren(hint('授权目录不可用。请检查文件夹位置和权限。'))
        return
      }
      if (!valid() || request!==ticket || turn!==sequence) return
      const existing=folders.find(f=>f.id===root.dataFolderId)
      const candidates=data.files.filter(f=>f.rootId===root.id)
      const paths=candidates.map(f=>f.path)
      const live=()=>valid()&&request===ticket&&turn===sequence&&roots.value===root.id&&part.isConnected
      const list=element('div','nb-folder-block'), footer=element('div','nb-row')
      const selected=new Set(), picks=[]
      const approve=button('确认归档',()=>work(async()=>{
        if (!valid()||request!==ticket||turn!==sequence) return
        const fresh=(await call('folderProjects')).projects.find(p=>p.id===project&&!p.archived)
        if (!fresh?.folders.some(f=>f.id===root.id && f.dataFolderId===root.dataFolderId))
          throw Error('项目目录的授权已改变，请重新选择。')
        const folder=(await call('notebookDatabaseState',{project_id:project})).folders.find(f=>f.id===root.dataFolderId)
        if (existing?.incomplete || folder?.revision!==existing?.revision)
          throw Error('数据目录成员或关联已变化，请重新打开数据库核对。')
        if (folder) await checkVersions(folder.linkedRecords.map(r=>r.id))
        const failures=[]
        let count=0
        for(const relative of selected) {
          if (!valid()) return
          try {
            await call('projectFolderFileImport',{projectId:project,folderId:root.id,relative,recordIds:[]})
            count++
          } catch(error) { failures.push(relative+' · '+error.message) }
        }
        await finish(join([count+' 个文件已处理',failures.length && failures.length+' 个未完成',failures[0]]))
      }),'btn primary')
      const count=hint('')
      const update=()=>{count.textContent='已选 '+selected.size+' 个';approve.disabled=!selected.size}
      for(const f of candidates) {
        const preview=button(uiText('预览'),()=>previewProjectFile({projectId:project,folderId:root.id,relative:f.path,
          dataFolderId:root.dataFolderId,paths,valid:live,request:call}),'nb-inline')
        preview.setAttribute('aria-label','预览 '+f.path)
        if(!/\.(csv|xlsx|tsv|txt|dat)$/iu.test(f.name)){
          list.append(line(element('span','project-file-label project-file-only',f.path),preview))
          continue
        }
        const archived=existing?.members.some(m=>m.relative===f.path)
        const row=checkbox(join([f.path,archived&&'已归档']),false,checked=>{
          if (checked) selected.add(f.path);else selected.delete(f.path)
          update()
        })
        row.children[0].disabled=!!archived
        if (!archived) picks.push([row.children[0],f.path])
        row.classList.add('project-file-label')
        list.append(line(row,preview))
      }
      const all=button('选择本页',()=>{
        const add=!!picks.find(([node])=>!node.checked)
        for(const [node,path] of picks) { node.checked=add;if(add) selected.add(path);else selected.delete(path) }
        update()
      })
      all.disabled=!picks.length
      if(!candidates.length) list.append(hint('本页没有可预览的文件。'))
      if(offset) footer.append(button(uiText('上一页'),()=>load(Math.max(0,offset-120))))
      if(Number.isInteger(data.nextOffset)) footer.append(button(uiText('下一页'),()=>load(data.nextOffset)))
      footer.append(gap(),count,approve)
      update()
      part.replaceChildren(line(all,hint(join([data.files.length+' 项',data.scanLimited&&'仅扫描到部分结果',...array(data.warnings)]))),
        list,hint('只处理本页勾选项，切换页面或查询会清空选择。原件保持不变。Excel 默认读取首张工作表。'),
        hint(existing?.linkedRecords.length?'新增文件会继承以下记录的关联。'+existing.linkedRecords.map(r=>r.name).join('、'):'不会自动关联实验记录。'),footer)
    }
    input.maxLength=120
    body.append(line(roots,input,button('查找',()=>load())),part)
    on(roots,'change',()=>load())
    await load()
  }
  function suggest() {
    const area=element('div','nb-folder-panel')
    const available=records.filter(r=>eligible(r)&&!dirty(r.id))
    const eligibleFile=d=>d.linksFingerprint && (!d.fieldMatchStatus || d.fieldMatchStatus==='manual') && !d.linkedRecords.some(r=>r.matchEvidence||pending(r.id))
    function local() {
      const ideas=[]
      for(const d of datasets.filter(eligibleFile)) for(const r of available) {
        const id=r.payload.structuredExperiment?.sampleId
        const proof=present(r.payload.notes,d.title)?'正文明确提到文件名 '+d.title:
          id && id.length>=3 && present(d.title,id)?'文件名含样品编号 '+id:''
        if(proof && !linked(d).some(x=>x.id===r.id))
          ideas.push({datasetId:d.id,recordId:r.id,evidence:proof})
      }
      return ideas
    }
    const review=async ai=>{
      if (!valid()) return
      const result=ai ? await call('notebookSuggestProjectLinks',{project_id:project,confirmed:true}) :
        await call('notebookValidateProjectLinks',{project_id:project,suggestions:local().slice(0,100)})
      if (!valid()) return
      const suggestions=result.suggestions.filter(x=>{
        const d=dataMap.get(x.datasetId)
        return d&&eligibleFile(d)&&d.linksFingerprint===x.linksFingerprint&&!pending(x.recordId)&&
          !linked(d).some(r=>r.id===x.recordId)
      })
      const selected=new Set(), list=element('div','nb-folder-block')
      const commit=button('确认新增关联',()=>work(async()=>{
        if(!valid()||!area.contains(commit)||!selected.size) return
        await checkVersions([...selected].map(x=>x.recordId))
        const groups=new Map()
        for(const item of selected) {
          const data=dataMap.get(item.datasetId)
          if (!groups.has(data)) groups.set(data,new Set(data.linkedRecords.map(r=>r.id)))
          groups.get(data).add(item.recordId)
        }
        let changed=0
        try {
          for(const [d,ids] of groups) {
            if (!valid()) return
            await call('notebookDatabaseSetLinks',{project_id:project,dataset_id:d.id,
              expected_links_fingerprint:d.linksFingerprint,record_ids:[...ids].sort()})
            changed++
          }
        } catch(error) { await finish('已处理 '+changed+' 份数据，后续未完成。'+error.message);return }
        await finish('已为 '+changed+' 份数据新增关联。')
      }),'btn primary')
      commit.disabled=true
      for(const suggestion of suggestions) {
        const d=dataMap.get(suggestion.datasetId), r=recordMap.get(suggestion.recordId)
        const row=checkbox(d.title+' → '+recordLabel(r),false,value=>{
          if(value) selected.add(suggestion);else selected.delete(suggestion)
          commit.disabled=!selected.size
          commit.textContent=selected.size?'确认新增 '+selected.size+' 项关联':'确认新增关联'
        })
        list.append(row,hint(suggestion.evidence))
      }
      if(!suggestions.length) list.append(hint('未发现有明确依据、可新增的关联。'))
      area.replaceChildren(note(ai?'AI 建议 · 请逐项复核':'本地匹配 · 请逐项复核'),list,
        hint('仅追加所选关联。已自动匹配或受保护的文件请在数据文件中单独复核。'),line(commit))
    }
    const localButton=button('本地查找',()=>work(()=>review(false)))
    const agent=button('AI 建议…',()=>work(async()=>{
      const settings=await call('settingsGet')
      if (!valid()) return
      if (settings.networkMode!=='cloud') {area.replaceChildren(hint('当前是本地模式，可先使用本地查找。'));return}
      if (records.some(r=>dirty(r.id)||r.state!=='confirmed')) {
        area.replaceChildren(hint('项目中有未保存内容或待审核草稿，请先处理后再请求建议。'))
        return
      }
      const confirm=button('确认发送并查找',()=>work(()=>area.contains(confirm)&&review(true)))
      area.replaceChildren(hint('向当前模型发送本项目的记录名称、日期、样品及实验单元编号、正文前 500 个字符，以及数据文件名称、来源和前 18 个字段名。建议不会直接写入关联。'),
        line(button(uiText('取消'),()=>area.replaceChildren()),confirm))
    }))
    body.append(hint('本地查找核对正文中的完整文件名和文件名中的样品编号，最多列出 100 项。'),
      line(localButton,agent),area)
  }
  const buttons=[]
  function select(index) {
    const request=++ticket
    body.replaceChildren()
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)))
    return [classify,associations,importFolder,suggest][index](request)
  }
  for(const [i,name] of ['记录分类','目录关联','授权目录','查找关联'].entries()) {
    const b=button(name,()=>select(i),'nb-tab')
    tabs.append(b)
    buttons.push(b)
  }
  const back=button(uiText('返回数据库'),close)
  header.append(element('h2','',projectName),gap(),back)
  sheet.append(header,tabs,body)
  on(sheet,'keydown',e=>{if(e.key==='Escape'){e.preventDefault();close()}})
  page.append(sheet)
  select(0)
  back.focus()
}
