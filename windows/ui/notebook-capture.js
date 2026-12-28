import {t as uiText} from './locale.js'
import {audioName,recordAudioTools} from './notebook-audio.js'
// Keep original observations in the editor's versioned draft. A recognition result
// is local, transient review text until explicitly copied or approved for analysis.
const imageName=name=>/\.(?:png|jpe?g)$/i.test(name)
const textName=name=>/\.(?:txt|md|markdown)$/i.test(name)
const formats=['png','jpg','jpeg','txt','md','markdown','pdf','wav','m4a']
const readable=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B'
function node(tag,css='',text){
  const el=document.createElement(tag)
  if(css)el.className=css
  if(text!==undefined)el.textContent=String(text)
  return el
}
function fold(title,css=''){
  const d=node('details',css)
  d.append(node('summary','',title))
  return d
}
function row(...items){
  const r=node('div','nb-row')
  r.append(...items)
  return r
}
const hint=s=>node('p','nb-hint',s)
const gap=()=>node('span','nb-space')
function area(label,css,max){
  const input=node('textarea','field '+css)
  input.setAttribute('aria-label',label)
  input.maxLength=max
  return input
}

export function captureRecord({call,toast,projectId,record,data,assets=[],alive,refresh,work,dirty,readonly,change,save}){
  const id=record?.id,project_id=projectId
  const locked=!!readonly||data.status==='archived'||data.entryType==='protocol'
  const attachmentIds=[...(data.attachment_ids||[])]
  const selected=new Set(data.captureImageIds||[])
  const meta=new Map(assets.map(a=>[a.id,a.payload]))
  const name=k=>meta.get(k)?.filename||'附件'
  const assetParams=k=>({project_id,id:k,record_id:id})
  const count=attachmentIds.length
  const details=fold('现场采集与附件'+(count?' · '+count:''),'nb-capture')
  const body=node('div','nc-body')
  const notice=node('p','nc-notice')
  notice.setAttribute('role','status')
  const original=area('实验原始记录','nc-original',40000)
  original.readOnly=locked
  original.value=data.captureText||''
  original.placeholder='写下现场观察、步骤或仪器读数…'
  const consent=node('section','nc-consent')
  const analysis=node('section','nc-analysis')
  const rows=new Map(),reviews=new Map()
  let actionId=0
  const valid=()=>alive()&&details.isConnected
  function invalidate(){
    ++actionId
    consent.replaceChildren()
  }
  function problem(e){
    if(!valid())return
    notice.textContent=e.message||String(e)
    notice.scrollIntoView({block:'nearest'})
  }
  function button(label,perform,style='btn'){
    const b=node('button',style,label)
    b.type='button'
    b.onclick=async()=>{
      if(!valid()||b.disabled)return
      b.disabled=true
      try{await perform(b)}catch(e){problem(e)}finally{b.disabled=false}
    }
    return b
  }
  function ready(){
    if(!valid()||locked)throw Error('记录已切换或只读，请重新核对。')
    if(!id||dirty())throw Error('请先保存当前记录，再操作附件或整理原文。')
  }
  function update(patch){
    if(!valid()||locked)return
    invalidate()
    change(patch)
    if(data.captureAnalysis)analysis.replaceChildren(hint('原始材料已修改，历史摘要请在原版本中核对。'))
    notice.textContent='尚未保存。请使用记录上方的保存按钮，或按 Ctrl+S。'
  }
  original.oninput=()=>update({captureText:original.value})
  original.onkeydown=e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&!e.isComposing){
      e.preventDefault()
      if(!locked&&dirty())Promise.resolve(save()).catch(problem)
    }
  }
  async function addFiles(){
    ready()
    invalidate()
    const paths=await call('host.pickFiles',{purpose:'notebookAttach',title:'添加现场图片、原文、录音或 PDF 附件',extensions:formats,multiple:true})
    if(!paths?.length||!valid())return
    ready()
    if(count+paths.length>100)throw Error('每条记录最多 100 个附件，请分批核对。')
    if(paths.filter(imageName).length+selected.size>6)throw Error('一次整理最多 6 张图片，请先取消部分图片的勾选并保存。')
    await work(async()=>{
      ready()
      let current=record,added=0,issue=''
      for(const path of paths){
        if(!valid()||dirty())break
        try{
          current=await call('notebookAttach',{project_id,id,path,expected_revision:current.revision,
            captureImage:imageName(path),captureTextFile:textName(path)})
          if(current.id!==id||current.project_id!==project_id)throw Error('记录标识发生变化，请重新载入。')
          added++
        }catch(e){issue=e.message;break}
      }
      if(!valid())return
      if(!added)throw Error(issue||'记录已发生变化，请重新添加附件。')
      const addedAudio=current.payload?.attachment_ids?.find(k=>!attachmentIds.includes(k))
      await refresh(paths.some(audioName)&&paths.length===1?addedAudio:undefined)
      toast(issue?'已处理 '+added+'/'+paths.length+' 个文件，已保存的附件会保留。'+issue:'已保存附件 · 版本 '+current.revision)
    })
  }

  async function readAsset(key){
    const source=await call('labOpenRecordAsset',assetParams(key))
    const expected=meta.get(key)
    if(!source.sha256||expected?.sha256&&source.sha256!==expected.sha256)throw Error('附件指纹发生变化。')
    return source
  }
  function showReview(key,review){
    const {check,box}=review
    const card=rows.get(key)
    if(!card||!valid())return
    card.open=true
    check.checked=false
    if(!box.isConnected)card.append(box)
  }
  function makeReview(key,sound=false){
    const box=node('div','nc-review')
    const status=hint(sound?'在下方修正转写文字，原件和机器转写将保留。':'核对识别内容，尤其是负号、小数点和单位。')
    const input=area(name(key)+' 识别内容','nc-transcript',sound?20000:8000)
    input.placeholder=sound?'手动补录或核对转写，最多 20,000 字。':'手动补录或修正识别文字，最多 8,000 字。'
    const check=node('input')
    check.type='checkbox'
    const label=node('label','nb-check')
    label.append(check,node('span','',sound?'已对照录音核实文字':'已对照图片核实文字'))
    function reset(){check.checked=false;invalidate()}
    input.oninput=reset
    check.onchange=()=>{invalidate();if(check.checked)notice.textContent=''}
    const append=button('追加到原始记录',()=>{
      if(!check.checked||!input.value.trim())throw Error('请先校对并确认识别文字。')
      const content=(sound?'【录音校对 · ':'【图片转录 · ')+name(key)+'】\n'+input.value.trim()
      if(original.value.includes(content))throw Error('当前原始记录已包含这段转录。')
      const merged=original.value?original.value+'\n\n'+content:content
      if(merged.length>40000)throw Error('追加后将超过 40,000 字，请精简转录。')
      original.value=merged
      // Reusing the transcription must not silently include the raw photograph as well.
      selected.delete(key)
      const select=rows.get(key).querySelector('.nc-use')
      if(select)select.checked=false
      update({captureText:merged,captureImageIds:[...selected]})
      notice.textContent=sound?'已追加到原始记录草稿，录音和机器转写不变。请保存记录。':'已追加到草稿，原图仍保留为附件，本次整理将使用转录文字。请保存记录。'
      original.focus()
      original.setSelectionRange(merged.length,merged.length)
    })
    box.append(status,input,row(label,gap(),append),hint(sound?'追加后请保存记录。校对文字保存在原始记录中，实验条件候选仍从正文和机器转写提取。':'校对框仅在本页临时保留。追加后会取消本图的整理勾选，保存记录可保留转录。'))
    return {check,input,status,box}
  }
  function controlsFor(key,card){
    const label=node('label','nb-check')
    const use=node('input','nc-use')
    use.type='checkbox'
    use.checked=selected.has(key)
    use.onchange=()=>{
      if(use.checked&&selected.size>=6){
        use.checked=false
        problem(Error('每次整理最多选择 6 张图片。'))
        return
      }
      if(use.checked)selected.add(key)
      else selected.delete(key)
      update({captureImageIds:[...selected]})
    }
    label.append(use,node('span','','纳入本次整理'))
    const lang=node('select','field')
    lang.setAttribute('aria-label','识别语言')
    for(const [k,title] of [['chi_sim+eng','中英混排'],['chi_sim','简体中文'],['eng','英语']])lang.add(new Option(title,k))
    const review=makeReview(key)
    reviews.set(key,review)
    const ocr=button('本机识别',async b=>{
      if(review.input.value.trim()&&!window.confirm('重新识别将替换校对框的内容，继续吗？'))return
      invalidate()
      b.textContent='识别中…'
      const previous=review.input.value
      try{
        const result=await call('windows.readCaptureText',{...assetParams(key),language:lang.value})
        if(!valid())return
        if(result.sha256!==meta.get(key)?.sha256)throw Error('图片指纹有变化，未采用识别结果。')
        if(previous!==review.input.value)throw Error('识别期间校对文字已变化，未覆盖现有内容。')
        invalidate()
        const text=result.text?.trim()||''
        showReview(key,review)
        if(!text||text.length>8000)throw Error(text?'识别结果超过 8,000 字，请手动补录关键内容。':'未识别出文字，可手动补录。')
        review.input.value=text
        const score=Number.isFinite(result.confidence)&&result.confidence>=0?' · 平均置信度 '+Math.round(result.confidence)+'/100':''
        review.status.textContent='本机识别'+score+' · 请核对数值、负号和单位后再使用。'
        notice.textContent=''
        review.input.focus()
      }finally{b.textContent='本机识别'}
    })
    const manual=button('手动补录',()=>{invalidate();showReview(key,review);review.input.focus()},'nb-inline')
    card.append(row(label,gap(),lang,ocr,manual))
  }
  function addAsset(key){
    const a=meta.get(key),title=name(key)
    const image=imageName(title)||selected.has(key)
    const card=fold(title+(a?.bytes?'  ·  '+readable(a.bytes):''),'nc-asset')
    rows.set(key,card)
    const display=node('div','nc-asset-preview')
    const saveCopy=button('另存附件',async()=>{
      const source=await readAsset(key)
      if(!valid())return
      const saved=await call('host.save',{name:source.name,base64:source.base64})
      if(saved&&valid())toast('已保存附件副本')
    },'nb-inline')
    const digest=fold('原件指纹','nc-hash')
    digest.append(node('code','',a?.sha256||'未记录'))
    card.append(row(digest,gap(),saveCopy),display)
    let loading=false
    card.ontoggle=async()=>{
      if(!card.open||loading||display.childElementCount||!valid()||!image&&!textName(title))return
      loading=true
      display.textContent='正在核对原件…'
      try{
        const source=await readAsset(key)
        if(!valid())return
        if(image&&['image/jpeg','image/png'].includes(source.mime)){
          const img=node('img')
          img.alt=title
          img.src='data:'+source.mime+';base64,'+source.base64
          display.replaceChildren(img)
        }else if(textName(title)&&source.bytes<=160000){
          const bytes=Uint8Array.from(atob(source.base64),c=>c.charCodeAt(0))
          const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8'
          display.replaceChildren(node('pre','',new TextDecoder(encoding,{fatal:true}).decode(bytes)))
        }else display.textContent='此附件可另存后查看。'
      }catch(e){display.textContent=e.message}
      finally{loading=false}
    }
    if(audioName(title))sound.attachment(key,title,card,display)
    else if(image&&!locked)controlsFor(key,card)
    return card
  }
  function showSummary(result){
    if(!result)return
    if(data.captureText!==record?.payload.captureText||JSON.stringify([...selected])!==JSON.stringify(result.imageIds)){
      analysis.append(hint('原始材料已修改，历史摘要请在原版本中核对。'))
      return
    }
    analysis.append(row(node('strong','',uiText('AI 摘要')),gap(),hint(result.model+(result.usedOCR?' · 文字识别':''))),
      node('p','',result.summary),hint('请对照原始记录复核。'))
    if(!result.quantities?.length)return
    const quantities=fold('关键量 · '+result.quantities.length)
    for(const q of result.quantities){
      const line=fold(q.label+' · '+q.value+' '+q.unit)
      line.append(node('blockquote','',q.quote))
      const source=rows.get(q.source)
      if(source)line.append(button('查看图片 · '+name(q.source),()=>{
        source.open=true
        source.scrollIntoView({block:'nearest'})
      },'nb-inline'))
      else if(q.source==='text')line.append(button('核对原始记录',()=>{
        original.focus()
        const start=original.value.indexOf(q.quote)
        if(start>=0)original.setSelectionRange(start,start+q.quote.length)
      },'nb-inline'))
      quantities.append(line)
    }
    analysis.append(quantities)
  }

  async function prepare(){
    ready()
    invalidate()
    const serial=actionId
    const settings=await call('settingsGet',{})
    if(!valid()||serial!==actionId)return
    ready()
    if(settings.networkMode!=='cloud')throw Error('本地模式下可以识别并保存原文。AI 整理需要联网，当前未发送任何材料。')
    const model=settings.modelOptions?.models?.find(m=>m.id===settings.model)
    if(!model||model.unavailable)throw Error('当前模型不可用，请先检查设置。')
    const vision=model.vision===true
    const text=record.payload.captureText||''
    const ids=record.payload.captureImageIds||[]
    if(!text.trim()&&!ids.length)throw Error('请先填写原始记录，或勾选需要整理的图片。')
    if(vision&&ids.reduce((n,key)=>n+(meta.get(key)?.bytes||0),0)>24*1024*1024)
      throw Error('发送的图片合计不能超过 24 MiB，请取消部分图片的勾选并保存。')
    const ocr={}
    const view=node('div','nc-sources')
    if(text.trim()){
      const raw=fold('现场原文 · '+text.length+' 字')
      raw.append(node('pre','',text))
      view.append(raw)
    }
    for(const key of ids){
      if(vision){
        view.append(node('p','','原图 · '+name(key)))
        continue
      }
      const review=reviews.get(key)
      if(!review?.check.checked||!review.input.value.trim()){
        if(review){showReview(key,review);review.input.focus()}
        throw Error('当前模型读取文字。请先识别并核实「'+name(key)+'」的文字，或取消该图的勾选后保存。')
      }
      ocr[key]=review.input.value.trim()
      const quote=fold(name(key)+' · 已核实转录')
      quote.append(node('pre','',ocr[key]))
      view.append(quote)
    }
    const scope=ids.length?(vision?'将发送所选图片的完整原图，可能含敏感信息。':'图片只发送下方已核实的文字，不发送原图。'):''
    const send=button('确认发送并整理',async b=>{
      if(!valid()||serial!==actionId||!consent.contains(b))return
      ready()
      await work(async()=>{
        ready()
        if(serial!==actionId||!consent.contains(b))return
        invalidate()
        notice.textContent='正在整理实验原始材料…'
        const updated=await call('notebookSummarizeCapture',{project_id,id,expected_revision:record.revision,
          ocr,confirmed:true,expectedModel:model.id,expectedVision:vision})
        if(!valid())return
        if(updated.id!==id||updated.project_id!==project_id||!updated.payload?.captureAnalysis)throw Error('整理结果需要重新核对。')
        await refresh()
        toast('已保存 AI 摘要，请核对原始材料。')
      })
    },'btn primary')
    notice.textContent=''
    consent.replaceChildren(node('strong','','发送给 '+(model.title||model.id)),
      node('p','',scope+'只发送下列材料，可能使用模型额度。整理结果将存入当前记录。'),view,
      row(button(uiText('取消'),invalidate),send))
    consent.scrollIntoView({block:'nearest'})
  }
  const sound=recordAudioTools({node,row,hint,button,gap,call,work,ready,valid,locked,readAsset,
    record,project_id,refresh,toast,invalidate,details,makeReview,showReview})
  details.dispose=sound.dispose
  details.revealAudio=key=>{
    const card=rows.get(key)
    if(!card?.classList.contains('nc-audio'))return
    details.open=true
    card.open=true
    card.scrollIntoView({block:'center'})
  }
  const files=node('div','nc-files')
  for(const key of attachmentIds)files.append(addAsset(key))
  showSummary(data.captureAnalysis)
  body.append(analysis,original)
  if(!locked){
    body.append(hint(id?'TXT 与 Markdown 会追加到原文。PNG、JPEG 单张不超过 12 MiB，最多选 6 张。PDF、PCM WAV 和 M4A 附件上限 40 MiB。录音仅在你启动后转写。':'请先保存记录，再添加附件或使用 AI 整理。'))
    if(id)body.append(row(button(uiText('添加附件'),addFiles),button('录音',sound.add),gap(),button(uiText('AI 整理'),prepare)))
  }
  body.append(files,consent,notice)
  details.append(body)
  details.open=!!id&&!!(count||data.captureText||data.captureAnalysis)
  return details
}
