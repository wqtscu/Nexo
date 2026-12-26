// Render only the verified local report. Never infer values from chart pixels.
export function inspection({report,session,ask,raw,ui:{el,button}}){
  const pane=el('div','fg-report')
  const card=el('div','fg-row fg-badges')
  for(const {label,value} of report.badges||[]){
    const badge=el('div')
    badge.append(el('small','',label),el('strong','',value))
    card.append(badge)
  }
  pane.append(el('strong','',report.title),el('div','fg-hint',report.subtitle||''))
  if(card.childElementCount)pane.append(card)
  if(ask){
    const answer=[...(session.messages||[])].reverse().find(m=>m.role==='assistant'&&m.interpretationArtifactId===report.artifactID&&!m.error)
    if(answer?.text)pane.append(el('p','fg-answer',answer.text))
  }
  function block(title,collapsed){
    const part=el(collapsed?'details':'section')
    part.append(el(collapsed?'summary':'strong','',title))
    pane.append(part)
    return part
  }
  function body(part,section){
    if(section.text)part.append(el('p','',section.text))
    for(const {label,value} of section.rows||[]){
      const line=el('div','fg-property')
      line.append(el('span','',label),el('span','',value))
      part.append(line)
    }
    const data=section.table
    if(data?.columns&&data.rows){
      const wrap=el('div','fg-table')
      const table=el('table')
      for(const [i,values] of [data.columns,...data.rows].entries()){
        const row=el('tr')
        for(const value of values)row.append(el(i?'td':'th','',value))
        table.append(row)
      }
      wrap.append(table)
      part.append(wrap)
    }
  }
  const composition=session.config?.composition
  if(!ask&&session.config?.plot_type==='composition'&&composition){
    // Native summary uses the default chart size and auto letters for this
    // report. The frozen composition is authoritative for labels and frames.
    const {layout,panels}=composition
    const frames=layout.frames
    const page=block('组图排版')
    body(page,{rows:[
      {label:'页面',value:layout.width_mm+' × '+Number(layout.height_mm.toFixed(3))+' mm'},
      {label:'面板',value:panels.length+' 个 · '+(frames?'自由布局':layout.columns+' 列')},
      {label:'标签',value:layout.labels?layout.label_pt+' pt':'隐藏'}
    ],text:'各面板使用保存时选定的版本，排版不改变原始测量值。'})
    const titles=report.sections?.[1]?.rows
    const list=block('面板与来源')
    for(const [i,p] of panels.entries()){
      const figure=session.figures.find(f=>f.id===p.figure_id)
      const version=figure?.versions?.find(v=>v.id===p.artifact_id)
      const label=layout.labels?(p.label??String.fromCharCode(97+i)):''
      const frame=frames?.[i]
      const source=titles?.[i]?.value||figure?.title||'面板 '+(i+1)
      const ref=p.dataset_id?'显微图':version?'v'+version.versionNumber:'已固定快照'
      const size=frame?' · '+Number(frame.width_mm.toFixed(2))+' × '+Number(frame.height_mm.toFixed(2))+' mm':''
      body(list,{rows:[{label:label||'面板 '+(i+1),value:source+' · '+ref+size}]})
    }
  }else for(const section of report.sections||[])body(block(section.title,section.collapsed),section)
  if(report.notes?.length){
    const notes=block('范围与注意事项',true)
    for(const note of report.notes)notes.append(el('p','',note))
    if(session.config?.plot_type==='composition')notes.open=true
  }
  if(ask&&report.suggestions?.length){
    const prompts=block('继续探索')
    for(const suggestion of report.suggestions){
      const choice=button(suggestion,()=>ask(suggestion),'fg-tab')
      choice.title='填入聊天输入框，确认后再发送'
      prompts.append(choice)
    }
  }
  if(report.footer)pane.append(el('small','',report.footer))
  if(raw){
    const extra=block('完整数值、参数与代码',true)
    extra.addEventListener('toggle',async()=>{
      if(!extra.open||extra.childElementCount>1)return
      const waiting=el('p','fg-hint','正在读取…')
      extra.append(waiting)
      try{
        const result=await raw()
        if(extra.isConnected)waiting.replaceWith(result)
      }catch(e){waiting.textContent=e.message}
    })
  }
  return pane
}

export function compareVersions({body,session,call,change,ui:{el,button,select}}){
  const {id,activeFigureId:figureId,artifact,versions}=session
  const candidates=[...versions].reverse().filter(v=>v.id!==artifact.id)
  const picker=select('对比版本',candidates.map(v=>[v.id,'版本 '+v.versionNumber]),candidates[0].id)
  const row=el('div','fg-row')
  const grid=el('div','fg-compare')
  const apply=button('切换到此版本',()=>change('selectVersion',{artifactId:picker.value}))
  row.append(picker,apply)
  body.append(row,grid,el('div','fg-hint','对比只读取预览，切换版本后才会更新当前图形。'))
  const load=artifactId=>call('windows.figure',{id,figureId,artifactId})
  let token=0
  async function draw(){
    const seq=++token,selected=candidates.find(v=>v.id===picker.value)
    apply.disabled=true
    grid.replaceChildren(el('span','fg-hint','正在读取版本预览…'))
    try{
      const pair=await Promise.all([load(selected.id),load(artifact.id)])
      if(seq!==token||!grid.isConnected)return
      grid.replaceChildren()
      for(const [index,version] of [selected,versions.find(v=>v.id===artifact.id)].entries()){
        const tile=el('section'),img=el('img')
        const name=(index?'当前 · ':'')+'版本 '+version.versionNumber
        img.alt=name
        img.src='data:image/png;base64,'+pair[index].base64
        tile.append(img,el('strong','',name))
        if(version.createdAt)tile.append(el('small','',new Date(version.createdAt).toLocaleString()))
        grid.append(tile)
      }
      apply.disabled=false
    }catch(e){if(seq===token)grid.replaceChildren(el('span','fg-hint',e.message))}
  }
  picker.addEventListener('change',draw)
  draw()
}
