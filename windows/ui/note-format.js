import {t as uiText} from './locale.js'
// A plain textarea handles input methods, text selection and paste. Only verified
// RTF text spans are rendered, never RTF destinations, HTML, or embedded objects.
const limit=350000
const styles={bold:1,italic:2,underline:4,strike:8,super:16,sub:32}
const commands={b:1,i:2,ul:4,strike:8}
const effects={bold:'b',italic:'i',underline:'ul',strike:'strike'}
const complex=/^(?:bin|object|objdata|pict|shp|field|fldinst|trowd|row|cell|attachment|html|htmltag|hidden|v|intbl|listtable|listtext|pntext|footnote|annotation|upr|header|footer|datafield|nonshppict|shppict|filetbl|stylesheet|revised|deleted|trackchanges|rtldoc|rtlpar|rtlch)$/i
const special={par:'\n',line:'\n',tab:'\t',emdash:'—',endash:'–',bullet:'•',lquote:'‘',rquote:'’',ldblquote:'“',rdblquote:'”'}
const node=(tag,cls='',text)=>{
  const el=document.createElement(tag)
  el.className=cls
  if(text!==undefined)el.textContent=text
  return el
}
const toggled=(mask,bit,value)=>value?mask|bit:mask&~bit
function letters(text,uc){
  return text.replace(/[^ -~]|[\\{}]/g,c=>{
    if(c==='\n')return '\\par '
    if(c==='\t')return '\\tab '
    if('\\{}'.includes(c))return '\\'+c
    const n=c.charCodeAt(0)
    return '\\u'+(n>32767?n-65536:n)+(uc?'?':' ')
  })
}
function paired(raw,text){
  if(raw.length>limit*3/4)return null
  const encoded=btoa(raw),map=richMap(encoded,text)
  return map&&{encoded,map}
}
export function fromPlain(text){
  if(typeof text!=='string'||text.length>100000)return null
  return paired('{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{\\fonttbl{\\f0\\fswiss\\fcharset0 Arial;}}\\f0\\fs30 '+letters(text,1)+'}',text)
}
export function richMap(encoded,text){
  if(typeof encoded!=='string'||encoded.length>limit||typeof text!=='string'||text.length>100000)return null
  let raw
  try{raw=atob(encoded)}catch{return null}
  if(!raw.startsWith('{\\rtf1\\ansi')||raw.includes('\0'))return null
  const tokens=/\\([a-zA-Z]+)(-?\d+)? ?|\\([\\{}]|\r?\n)|\\'([0-9a-fA-F]{2})|\\\*|./sy
  const stack=[],runs=[]
  let skip=false,uc=1,mask=0,size=30,i=0,endUC=1,endAt=0
  while(i<raw.length){
    const start=i
    tokens.lastIndex=i
    const token=tokens.exec(raw)
    if(!token)return null
    i=tokens.lastIndex
    const [literal,word,arg,escaped,hex]=token
    if(literal==='{'){
      if(stack.length>=80||(!stack.length&&start))return null
      stack.push({skip,uc,mask,size})
      continue
    }
    if(literal==='}'){
      if(!stack.length)return null
      if(stack.length===1){endUC=uc;endAt=start}
      ;({skip,uc,mask,size}=stack.pop())
      continue
    }
    if(literal==='\r'||literal==='\n')continue
    if(!stack.length)return null
    if(word&&complex.test(word))return null
    if(literal==='\\*'){
      if(!/^\\(?:expandedcolortbl|generator|fontname|falt)\b/.test(raw.slice(i,i+32)))return null
      skip=true
    }
    if(['fonttbl','colortbl','info'].includes(word))skip=true
    if(skip)continue
    let char
    if(word==='uc'){
      uc=Number(arg)
      if(uc!==0&&uc!==1)return null
      continue
    }else if(word==='u'){
      if(!arg||Number(arg)<-32768||Number(arg)>65535)return null
      char=String.fromCharCode(Number(arg))
      if(uc&&raw[i++]!=='?')return null
    }else if(Object.hasOwn(special,word))char=special[word]
    else if(word){
      if(Object.hasOwn(commands,word))mask=toggled(mask,commands[word],arg!=='0')
      else if(word==='plain'){mask=0;size=24}
      else if(word==='fs'&&Number(arg)>0)size=Number(arg)
      else if(word==='ulnone')mask&=~styles.underline
      else if(['super','sub','nosupersub'].includes(word))mask=(mask&~48)|(arg==='0'?0:(styles[word]||0))
      continue
    }else if(escaped)char=escaped.endsWith('\n')?'\n':escaped
    else if(hex)char=String.fromCharCode(parseInt(hex,16))
    else if(literal==='\\')return null
    else char=literal
    if(char!==text[runs.length])return null
    runs.push({start,end:i,uc,mask,size})
  }
  return stack.length||!endAt||runs.length!==text.length?null:{raw,runs,endAt,endUC}
}
function boundaries(text,left,right){
  if(left>0&&/[\ud800-\udbff]/.test(text[left-1]))left--
  if(right<text.length&&/[\udc00-\udfff]/.test(text[right]))right++
  return [left,right]
}
export function editRich(map,before,after,selection){
  if(!map||after.length>100000)return null
  let left=0,last=before.length,end=after.length
  const stop=selection&&after.startsWith(before.slice(0,selection.start))?selection.start:last
  while(left<stop&&before[left]===after[left])left++
  while(last>left&&end>left&&before[last-1]===after[end-1]){last--;end--}
  const [l,r]=boundaries(before,left,last)
  end+=r-last;left=l;last=r
  const {raw,runs}=map
  const near=runs[left]||runs.at(-1)
  let at=runs[left]?.start??near?.end??map.endAt
  const inserted=letters(after.slice(left,end),near?.uc??map.endUC)
  // Keep control words and group boundaries, even across a multi-run deletion.
  const parts=[raw.slice(0,at),'{}',inserted]
  for(let j=left;j<last;j++){
    parts.push(raw.slice(at,runs[j].start))
    at=runs[j].end
  }
  return paired(parts.join('')+raw.slice(at),after)
}
const active=(map,left,right,bit)=>{
  if(!map||!map.runs.length||right>map.runs.length)return false
  if(left===right)return !!((map.runs[left]||map.runs.at(-1)).mask&bit)
  for(let j=left;j<right;j++)if(!(map.runs[j].mask&bit))return false
  return true
}
export function formatRange(map,text,from,to,key,on){
  if(!map||from<0||to>text.length||from>=to||!Number.isInteger(from)||!Number.isInteger(to))return null
  const [left,right]=boundaries(text,from,to)
  const bit=styles[key]
  let command
  if(bit){
    const enable=on??!active(map,left,right,bit)
    command=bit>=16?(enable?key:'nosupersub'):effects[key]+(enable?'':'0')
  }else command=({body:'fs30\\b0',heading1:'fs46\\b',heading2:'fs36\\b',clear:'b0\\i0\\strike0\\ulnone\\nosupersub\\fs30'})[key]
  if(!command||typeof command!=='string')return null
  const {raw,runs}=map
  let at=0
  const parts=[]
  // Never open a group around an existing RTF command or an unmatched brace.
  for(let j=left;j<right;){
    const start=runs[j].start
    let end=runs[j++].end
    while(j<right&&runs[j].start===end)end=runs[j++].end
    parts.push(raw.slice(at,start),'{\\'+command+' ',raw.slice(start,end),'}')
    at=end
  }
  return paired(parts.join('')+raw.slice(at),text)
}

function paint(target,text,map){
  target.replaceChildren()
  if(!map){target.textContent=text;return}
  for(let i=0;i<text.length;){
    const {mask,size}=map.runs[i]
    let end=i+1
    while(end<text.length&&map.runs[end].mask===mask&&map.runs[end].size===size)end++
    const cls=['nf-span',size>=44?'nf-h1':size>=35?'nf-h2':'']
    for(const [name,bit] of Object.entries(styles))if(mask&bit)cls.push('nf-'+name)
    target.append(node('span',cls.join(' '),text.slice(i,end)))
    i=end
  }
}
export function noteHistory(payload){
  const target=node('div','nb-pre nf-history')
  const text=payload.notes||''
  if(!text)target.textContent='无正文'
  else paint(target,text,payload.notesRTF&&richMap(payload.notesRTF,text))
  return target
}

export function noteEditor({note,data,protectedEntry,change,toast}){
  let text=note.value,rtf=data.notesRTF||'',pairedText=data.richText??data.notes??''
  let map=rtf?richMap(rtf,pairedText):null
  const complex=!!rtf&&(!map||(data.richText===undefined&&text!==pairedText))
  const view=node('section','nb-format'),bar=node('div','nf-bar')
  const display=node('div','nf-editor'),preview=node('div','nf-preview')
  const output=node('div','nf-display'),info=node('span','nf-caption','格式预览')
  const message=node('p','nb-hint')
  note.readOnly=complex||protectedEntry
  const result={
    view,
    patch:()=>rtf?{notesRTF:rtf,richText:pairedText}:{},
    invalid:()=>!complex&&!!map&&text!==pairedText
  }
  if(complex){
    view.append(note,node('p','nb-hint','正文含复杂格式或与原文不符，仅显示文字。修改实验条件不会重写原始富文本。'))
    return result
  }
  preview.append(info,output)
  display.append(note,preview)
  output.setAttribute('aria-label','格式预览')
  view.append(bar,display,message)
  if(protectedEntry){
    bar.hidden=message.hidden=true
    preview.hidden=!map
    if(map)paint(output,pairedText,map)
    return result
  }
  let showing=!!map,selection=null,pending=new Map(),lastEdit=0,composing=false
  const past=[],future=[],buttons=new Map()
  const range=()=>({start:note.selectionStart||0,end:note.selectionEnd||0})
  const snapshot=()=>({text,rtf,pairedText,...range()})
  function remember(state,merge=false){
    if(!merge||!past.length)past.push(state)
    future.length=0
    let size=0
    for(let i=past.length-1;i>=0;i--){
      size+=past[i].text.length+past[i].rtf.length
      if(size>1600000||past.length-i>50){past.splice(0,i+1);break}
    }
  }
  function focus(start,end=start){
    note.focus({preventScroll:true})
    note.setSelectionRange(start,end)
  }
  function restore(from,to){
    if(!from.length||composing)return
    to.push(snapshot())
    const s=from.pop()
    text=note.value=s.text
    rtf=s.rtf;pairedText=s.pairedText
    map=rtf?richMap(rtf,pairedText):null
    pending.clear();lastEdit=0;selection=null
    focus(s.start,s.end)
    updated()
  }
  function updateButtons(){
    const {start,end}=range()
    undo.disabled=!past.length
    redo.disabled=!future.length
    for(const [key,btn] of buttons){
      const pressed=start===end&&pending.has(key)?pending.get(key):active(map,start,end,styles[key])
      btn.setAttribute('aria-pressed',String(pressed))
      btn.disabled=result.invalid()
    }
    reveal.setAttribute('aria-pressed',String(showing))
    reveal.disabled=!map||result.invalid()
    message.hidden=!pending.size
    message.textContent=pending.size?'下一处输入将使用所选格式。按 Esc 结束。':''
  }
  function draw(){
    preview.hidden=!map||!showing||result.invalid()
    if(!preview.hidden)paint(output,pairedText,map)
    updateButtons()
  }
  function updated(){draw();change()}
  function action(text,title,fn,key){
    const btn=node('button','nf-action',text)
    btn.type='button'
    btn.title=title
    btn.setAttribute('aria-label',title)
    btn.onmousedown=e=>e.preventDefault()
    btn.onclick=()=>{if(!composing&&!btn.disabled)fn()}
    if(key)buttons.set(key,btn)
    bar.append(btn)
    return btn
  }
  function format(key){
    if(composing||result.invalid())return
    let {start,end}=range()
    if(['heading1','heading2','body'].includes(key)){
      start=start?text.lastIndexOf('\n',start-1)+1:0
      end=text.indexOf('\n',Math.max(start,end-1))
      if(end<0)end=text.length
    }
    if(start===end){
      if(!Object.hasOwn(styles,key)){
        pending.clear();updateButtons();note.focus()
        if(key!=='clear')toast('请先输入段落内容。')
        return
      }
      const enable=!(pending.get(key)??active(map,start,end,styles[key]))
      if(key==='super'||key==='sub')pending.delete(key==='super'?'sub':'super')
      pending.set(key,enable)
      updateButtons()
      note.focus()
      return
    }
    const base=map||fromPlain(text)?.map
    const rich=formatRange(base,text,start,end,key)
    if(!rich)return toast('无法完整保留格式或已超过容量，请缩短正文。')
    remember(snapshot())
    rtf=rich.encoded;map=rich.map;pairedText=text;showing=true
    lastEdit=0;pending.clear()
    focus(start,end)
    updated()
  }
  function input(e){
    const after=note.value
    if(text===after)return
    const prior={...snapshot(),...selection}
    const when=Date.now()
    const typing=e.inputType==='insertText'&&selection&&selection.start===selection.end
    remember(prior,typing&&when-lastEdit<600&&selection.start===lastEnd)
    lastEdit=typing?when:0
    lastEnd=note.selectionEnd
    let next=map&&editRich(map,pairedText,after,selection)
    if(pending.size&&selection&&selection.start===selection.end&&lastEnd>selection.start){
      if(!map)next=fromPlain(after)
      for(const [key,value] of pending)if(next)next=formatRange(next.map,after,selection.start,lastEnd,key,value)
      showing=true
      if(!next&&!map){pending.clear();toast('已保留输入的文字。正文过长，未能应用格式。')}
    }
    if(next){map=next.map;rtf=next.encoded;pairedText=after}
    text=after
    selection=null
    updated()
  }
  function prefix(key){
    if(result.invalid())return
    const {start}=range(),left=start?text.lastIndexOf('\n',start-1)+1:0
    const check=key==='check'&&['☐','☑'].includes(text[left])
    const mark=check?(text[left]==='☐'?'☑':'☐'):({check:'☐ ',bullet:'• ',number:'1. '})[key]
    if(text.length+mark.length-Number(check)>note.maxLength)return toast('正文已达长度上限。')
    selection=range()
    selection.start=left;selection.end=left+Number(check)
    pending.clear()
    note.setRangeText(mark,left,selection.end,'preserve')
    input({inputType:'insertReplacementText'})
    note.focus()
  }
  let lastEnd=-1
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label','正文格式')
  const undo=action('↶','撤销正文更改',()=>restore(past,future))
  const redo=action('↷','重做正文更改',()=>restore(future,past))
  bar.append(node('span','nf-divider'))
  const paragraph=node('select','nf-paragraph')
  paragraph.setAttribute('aria-label','段落与列表')
  for(const [id,label] of [['','段落'],['body','正文'],['heading1','标题 1'],['heading2','标题 2'],
    ['bullet','项目列表'],['number','编号步骤'],['check','待办 / 切换完成']]){
    const option=node('option','',label);option.value=id;paragraph.append(option)
  }
  paragraph.onchange=()=>{
    const key=paragraph.value
    paragraph.value=''
    if(['check','bullet','number'].includes(key))prefix(key)
    else if(key)format(key)
  }
  bar.append(paragraph,node('span','nf-divider'))
  const commands=[['B','粗体','bold','Ctrl+B'],['I','斜体','italic','Ctrl+I'],['U','下划线','underline','Ctrl+U'],
    ['S','删除线','strike','Ctrl+Shift+X'],['x²','上标','super','Ctrl+Shift+='],['x₂','下标','sub','Ctrl+=']]
  for(const [icon,name,key,shortcut] of commands){
    const btn=action(icon,name,()=>format(key),key)
    btn.classList.add('nf-'+key+'-key')
    btn.title=name+'  '+shortcut
  }
  action('清除','清除所选文字格式',()=>format('clear'))
  bar.append(node('span','nb-space'))
  const reveal=action(uiText('预览'),'显示格式预览',()=>{showing=!showing;draw()})
  note.addEventListener('compositionstart',()=>{composing=true})
  note.addEventListener('compositionend',()=>{composing=false})
  note.addEventListener('pointerdown',()=>{pending.clear();lastEdit=0;updateButtons()})
  note.addEventListener('select',updateButtons)
  note.addEventListener('keyup',updateButtons)
  note.addEventListener('click',updateButtons)
  note.addEventListener('keydown',e=>{
    if(e.isComposing||composing||e.altKey)return
    if(e.key==='Escape'||/^(Arrow|Home|End|Page)/.test(e.key)){
      pending.clear();lastEdit=0;updateButtons();return
    }
    if(!e.ctrlKey&&!e.metaKey)return
    const key=e.key.toLowerCase()
    const command=(key==='='||key==='+')?(e.shiftKey?'super':'sub'):e.shiftKey?(key==='x'?'strike':''):({b:'bold',i:'italic',u:'underline'})[key]
    if(!command&&key!=='z'&&key!=='y')return
    e.preventDefault();e.stopPropagation()
    if(command)format(command)
    else if(key==='y'||e.shiftKey)restore(future,past)
    else restore(past,future)
  })
  note.addEventListener('beforeinput',e=>{
    if(e.inputType==='historyUndo'||e.inputType==='historyRedo'){
      if(e.cancelable){
        e.preventDefault()
        if(e.inputType==='historyUndo')restore(past,future)
        else restore(future,past)
      }
      return
    }
    selection=range()
    if(e.inputType==='deleteContentBackward'&&selection.start===selection.end)selection.start=Math.max(0,selection.start-1)
    if(selection.start!==selection.end&&!e.isComposing)pending.clear()
  })
  note.addEventListener('input',input)
  draw()
  return result
}
