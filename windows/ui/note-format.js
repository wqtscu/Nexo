import {t as uiText} from './locale.js'
// A plain textarea handles input methods, text selection and paste. Only verified
// RTF text spans are rendered, never RTF destinations, HTML, or embedded objects.
const limit=350000
const styles={bold:1,italic:2,underline:4,strike:8,super:16,sub:32}
const commands={b:1,i:2,ul:4,strike:8}
const effects={bold:'b',italic:'i',underline:'ul',strike:'strike'}
const complex=/^(?:bin|object|objdata|pict|shp|field|fldinst|nestcell|nestrow|nesttableprops|clmgf|clmrg|clvmgf|clvmrg|attachment|html|htmltag|hidden|v|listtable|listtext|pntext|footnote|annotation|upr|header|footer|datafield|nonshppict|shppict|filetbl|stylesheet|revised|deleted|trackchanges|rtldoc|rtlpar|rtlch)$/i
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
  const stack=[],runs=[],rows=[]
  let row=null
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
    // Cocoa stores one newline per cell in the parallel plain-text copy.
    // Accept only flat, complete rows with ordered edges and matching text.
    if(word==='trowd'){
      if(row)return null
      row={start:runs.length,rawStart:start,cells:[],edges:[],depth:stack.length}
      continue
    }else if(word==='cellx'){
      if(!row||row.cells.length||!arg||row.edges.length>=10||Number(arg)<=0||
         Number(arg)>100000||Number(arg)<=(row.edges.at(-1)||0))return null
      row.edges.push(Number(arg))
      continue
    }else if(word==='intbl'){
      if(!row&&arg!=='0')return null
      continue
    }else if(word==='cell'){
      if(!row||row.cells.length>=row.edges.length)return null
      row.cells.push({start:row.next??row.start,end:runs.length})
      row.next=runs.length+1
      char='\n'
    }else if(word==='row'){
      if(!row||row.depth!==stack.length||row.next!==runs.length||
         row.cells.length<2||row.cells.length!==row.edges.length)return null
      rows.push({...row,end:runs.length,rawEnd:i})
      row=null
      continue
    }else if(word==='uc'){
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
    runs.push({start,end:i,uc,mask,size,cell:word==='cell'})
  }
  return row||stack.length||!endAt||runs.length!==text.length?null:{raw,runs,rows,endAt,endUC}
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
  const near=map.runs[left]||map.runs.at(-1)
  const inserted=letters(after.slice(left,end),near?.uc??map.endUC)
  return spliceRich(map,left,last,after,inserted)
}
function spliceRich(map,left,last,after,inserted){
  const {raw,runs}=map
  let at=runs[left]?.start??(runs.at(-1)?.cell?map.endAt:runs.at(-1)?.end)??map.endAt
  // Keep control words and group boundaries, even across a multi-run deletion.
  const parts=[raw.slice(0,at),'{}',inserted]
  for(let j=left;j<last;j++){
    if(runs[j].cell)return null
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
    if(runs[j].cell){j++;continue}
    const start=runs[j].start
    let end=runs[j++].end
    while(j<right&&!runs[j].cell&&runs[j].start===end)end=runs[j++].end
    parts.push(raw.slice(at,start),'{\\'+command+' ',raw.slice(start,end),'}')
    at=end
  }
  return paired(parts.join('')+raw.slice(at),text)
}

function rowRTF(cells){
  const edge='\\clbrdrt\\brdrs\\brdrw10\\clbrdrl\\brdrs\\brdrw10\\clbrdrb\\brdrs\\brdrw10\\clbrdrr\\brdrs\\brdrw10'
  const edges=cells.map((_,i)=>edge+'\\cellx'+Math.round((i+1)*9000/cells.length)).join('')
  return '\\trowd\\trgaph108'+edges+'\\pard\\intbl '+cells.map(c=>c+'\\cell ').join('')+'\\row\\pard '
}
// Emit only verified style runs, never copy an imported control group into a new document.
function bodyRTF(text,map){
  if(!map)return letters(text,1)
  function spans(first,last){
    const parts=[]
    for(let i=first;i<last;){
      const {mask,size}=map.runs[i]
      let end=i+1
      while(end<last&&map.runs[end].mask===mask&&map.runs[end].size===size)end++
      const effect=Object.entries(styles).filter(([,bit])=>mask&bit).map(([key])=>'\\'+(effects[key]||key)).join('')
      parts.push('{\\plain\\fs'+Math.max(8,Math.min(size,240))+effect+' '+letters(text.slice(i,end),1)+'}')
      i=end
    }
    return parts.join('')
  }
  const parts=[]
  let i=0
  for(const row of map.rows){
    parts.push(spans(i,row.start),rowRTF(row.cells.map(c=>spans(c.start,c.end))))
    i=row.end
  }
  parts.push(spans(i,text.length))
  return parts.join('')
}
export function exportNote(title,detail,text,map){
  const heading=letters(title+'\n'+detail+'\n\n',1)
  const raw='{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{\\fonttbl{\\f0\\fswiss Arial;}}\\f0{\\fs36 '+heading+'}\\fs30 '+bodyRTF(text,map)+'}'
  return btoa(raw)
}
export function dateSection(now=new Date(),language=document.documentElement.lang){
  const options={year:'numeric',month:'long',day:'numeric',weekday:'long'}
  const day=new Intl.DateTimeFormat(language||'zh-Hans',options).format(now)
  return {text:'\n'+day+'\n\n',raw:'\\par {\\b\\fs26 '+letters(day,1)+'}\\par\\par '}
}
export function tableSection(rows,columns){
  if(!Number.isInteger(rows)||!Number.isInteger(columns)||rows<2||rows>30||columns<2||columns>10)
    throw Error(uiText('表格需要 2 到 30 行、2 到 10 列。'))
  let raw='\\par ',text='\n'
  for(let r=0;r<rows;r++){
    const cells=[]
    for(let c=0;c<columns;c++){
      const value=r?'':uiText('列')+' '+(c+1)
      text+=value+'\n'
      cells.push('{\\fs28'+(r?'':'\\b')+' '+letters(value,1)+'}')
    }
    raw+=rowRTF(cells)
  }
  return {raw:raw+'\\par ',text:text+'\n'}
}
export function protocolSection(source){
  const body=source.notes||''
  const map=source.notesRTF?richMap(source.notesRTF,body):null
  if(source.notesRTF&&!map)return null
  const heading='\n'+source.name+'\n'
  return {text:heading+body,raw:letters(heading,1)+bodyRTF(body,map)}
}
export function insertBlock(map,before,start,end,block){
  if(!map||!block||start<0||end<start||end>before.length||
     map.rows.some(r=>start>=r.start&&start<r.end))return null
  const [left,right]=boundaries(before,start,end)
  const text=before.slice(0,left)+block.text+before.slice(right)
  if(text.length>100000)return null
  const rich=spliceRich(map,left,right,text,'{\\uc1\\plain\\fs30 '+block.raw+'}')
  return rich&&{...rich,text,caret:left+block.text.length}
}
export function removeTable(map,before,position){
  if(!map)return null
  const {rows,raw}=map
  let a=rows.findIndex(r=>r.start<=position&&position<r.end)
  if(a<0)return null
  let b=a
  while(a>0&&rows[a-1].end===rows[a].start)a--
  while(b+1<rows.length&&rows[b+1].start===rows[b].end)b++
  const first=rows[a],last=rows[b]
  const text=before.slice(0,first.start)+before.slice(last.end)
  const rich=paired(raw.slice(0,first.rawStart)+'{}'+raw.slice(last.rawEnd),text)
  return rich&&{...rich,text,caret:first.start}
}

function paint(target,text,map,selectCell){
  target.replaceChildren()
  if(!map){target.textContent=text;return}
  let first=0,table
  for(const row of map.rows){
    if(!table||first!==row.start){
      paintSpans(target,text,map,first,row.start)
      table=node('table','nf-table')
      target.append(table)
    }
    const line=node('tr')
    for(const cell of row.cells){
      const field=node('td')
      paintSpans(field,text,map,cell.start,cell.end)
      if(selectCell){
        field.tabIndex=0
        field.title=uiText('编辑单元格')
        field.onclick=()=>selectCell(cell)
        field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();selectCell(cell)}}
      }
      line.append(field)
    }
    table.append(line)
    first=row.end
  }
  paintSpans(target,text,map,first,text.length)
}
function paintSpans(target,text,map,from,to){
  for(let i=from;i<to;){
    const {mask,size}=map.runs[i]
    let end=i+1
    while(end<to&&map.runs[end].mask===mask&&map.runs[end].size===size)end++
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

function printNote(title,text,map){
  if(document.getElementById('nf-print'))return
  const page=node('article','nf-display')
  page.id='nf-print'
  const body=node('div')
  paint(body,text,map)
  page.append(node('h1','',title),body)
  document.body.append(page)
  const done=()=>{page.remove();window.removeEventListener('afterprint',done)}
  window.addEventListener('afterprint',done)
  try{window.print()}catch(error){done();throw error}
}
export function noteEditor({note,data,protectedEntry,change,toast,protocols=[]}){
  let text=note.value,rtf=data.notesRTF||'',pairedText=data.richText??data.notes??''
  let links=data.protocolLinks||[]
  let map=rtf?richMap(rtf,pairedText):null
  const complex=!!rtf&&(!map||(data.richText===undefined&&text!==pairedText))
  const view=node('section','nb-format'),bar=node('div','nf-bar')
  const display=node('div','nf-editor'),preview=node('div','nf-preview')
  const output=node('div','nf-display'),info=node('span','nf-caption',uiText('格式预览'))
  const message=node('p','nb-hint')
  note.readOnly=complex||protectedEntry
  const result={
    view,
    patch:()=>({...(rtf?{notesRTF:rtf,richText:pairedText}:{}),...(links.length?{protocolLinks:links}:{})}),
    export:(title,date)=>exportNote(title,date,text,complex?null:map),
    print:title=>printNote(title,text,complex?null:map),
    plainOnly:complex,
    invalid:()=>!complex&&!!map&&text!==pairedText
  }
  if(complex){
    view.append(note,node('p','nb-hint','正文含复杂格式或与原文不符，仅显示文字。修改实验条件不会重写原始富文本。'))
    return result
  }
  preview.append(info,output)
  display.append(note,preview)
  output.setAttribute('aria-label',uiText('格式预览'))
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
  const snapshot=()=>({text,rtf,pairedText,links,...range()})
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
    rtf=s.rtf;pairedText=s.pairedText;links=s.links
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
    if(!preview.hidden)paint(output,pairedText,map,cell=>focus(cell.start,cell.end))
    provenance.hidden=!links.length
    provenance.textContent=links.map(l=>l.name+' · v'+l.revision).join(' / ')
    updateButtons()
  }
  function updated(){draw();change()}
  function action(text,title,fn,key){
    const btn=node('button','nf-action',text)
    btn.type='button'
    btn.title=uiText(title)
    btn.setAttribute('aria-label',uiText(title))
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
  function insert(block,source){
    if(composing||result.invalid())return
    const {start,end}=range()
    const next=insertBlock(map||fromPlain(text)?.map,text,start,end,block)
    if(!next)return toast(uiText('请在表格外插入，并检查正文长度。'))
    applyBlock(next,source)
  }
  function applyBlock(next,source){
    remember(snapshot())
    if(source)links=[...links,{id:source.id,revision:source.revision,name:source.payload.name}]
    note.value=text=pairedText=next.text
    map=next.map;rtf=next.encoded;showing=true
    selection=null;lastEdit=0;pending.clear()
    insertPanel.hidden=true
    focus(next.caret)
    updated()
  }
  let lastEnd=-1
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label',uiText('正文格式'))
  const undo=action('↶','撤销正文更改',()=>restore(past,future))
  const redo=action('↷','重做正文更改',()=>restore(future,past))
  bar.append(node('span','nf-divider'))
  const paragraph=node('select','nf-paragraph')
  paragraph.setAttribute('aria-label',uiText('段落与列表'))
  for(const [id,label] of [['','段落'],['body','正文'],['heading1','标题 1'],['heading2','标题 2'],
    ['bullet','项目列表'],['number','编号步骤'],['check','待办 / 切换完成']]){
    const option=node('option','',uiText(label));option.value=id;paragraph.append(option)
  }
  paragraph.onchange=()=>{
    const key=paragraph.value
    paragraph.value=''
    if(['check','bullet','number'].includes(key))prefix(key)
    else if(key)format(key)
  }
  bar.append(paragraph,node('span','nf-divider'))
  const menu=node('select','nf-paragraph nf-insert')
  menu.setAttribute('aria-label',uiText('插入'))
  for(const [key,label] of [['','插入'],['day','日期分节'],['table','表格…'],['check','待办步骤'],['protocol','实验方案…'],['remove','移除当前表格']]){
    const option=node('option','',uiText(label));option.value=key;menu.append(option)
  }
  const insertPanel=node('div','nf-insertion'),provenance=node('div','nf-provenance')
  provenance.setAttribute('aria-label',uiText('本条记录使用的方案'))
  insertPanel.hidden=true
  view.insertBefore(insertPanel,display)
  view.append(provenance)
  const panelButton=(title,fn)=>{
    const b=node('button','btn',uiText(title));b.type='button';b.onclick=fn
    insertPanel.append(b)
  }
  menu.onchange=()=>{
    const key=menu.value
    menu.value=''
    insertPanel.hidden=true
    if(!key||composing||result.invalid())return
    if(key==='day')return insert(dateSection())
    if(key==='check')return prefix('check')
    if(key==='remove'){
      const next=removeTable(map,text,range().start)
      if(!next)return toast(uiText('请先选中表格中的单元格。'))
      if(window.confirm(uiText('移除整张表格和单元格内容？')))applyBlock(next)
      return
    }
    insertPanel.replaceChildren()
    insertPanel.hidden=false
    if(key==='table'){
      const dimension=(name,initial,max)=>{
        const field=node('input','field')
        field.type='number';field.min=2;field.max=max;field.required=true;field.value=initial
        const label=node('label','',uiText(name));label.append(field);insertPanel.append(label)
        return field
      }
      const rows=dimension('行',4,30),cols=dimension('列',3,10)
      panelButton('插入表格',()=>{
        if(rows.reportValidity()&&cols.reportValidity())insert(tableSection(rows.valueAsNumber,cols.valueAsNumber))
      })
      rows.focus()
    }else{
      const picker=node('select','field')
      picker.setAttribute('aria-label',uiText('实验方案'))
      const summary=node('p','nb-hint')
      for(const p of protocols)picker.add(new Option(p.payload.name+' · v'+p.revision))
      picker.onchange=()=>{summary.textContent=(protocols[picker.selectedIndex]?.payload.notes||'').slice(0,160)}
      if(protocols.length){
        insertPanel.append(picker)
        panelButton('插入记录',()=>{
          const source=protocols[picker.selectedIndex]
          if(links.length>=100)return toast(uiText('方案关联过多'))
          const block=protocolSection(source.payload)
          if(!block)return toast(uiText('无法完整保留此方案的格式。'))
          insert(block,source)
        })
        picker.onchange();picker.focus()
      }else summary.textContent=uiText('请先新建并保存一份实验方案。')
      insertPanel.append(summary)
    }
    panelButton('取消',()=>{insertPanel.hidden=true;note.focus()})
  }
  bar.append(menu)
  const commands=[['B','粗体','bold','Ctrl+B'],['I','斜体','italic','Ctrl+I'],['U','下划线','underline','Ctrl+U'],
    ['S','删除线','strike','Ctrl+Shift+X'],['x²','上标','super','Ctrl+Shift+='],['x₂','下标','sub','Ctrl+=']]
  for(const [icon,name,key,shortcut] of commands){
    const btn=action(icon,name,()=>format(key),key)
    btn.classList.add('nf-'+key+'-key')
    btn.title=uiText(name)+'  '+shortcut
  }
  action(uiText('清除'),'清除所选文字格式',()=>format('clear'))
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
    if(e.key==='Tab'&&map?.rows.length&&!result.invalid()){
      const cells=map.rows.flatMap(r=>r.cells),{start}=range()
      const i=cells.findIndex(c=>start>=c.start&&start<=c.end)
      const next=i>=0&&cells[i+(e.shiftKey?-1:1)]
      if(next){e.preventDefault();pending.clear();focus(next.start,next.end);return}
    }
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

// Executed only by the isolated WebView2 smoke check, without saving records.
export function testNoteEditor(){
  const note=node('textarea')
  note.value='H2O';note.maxLength=100000
  const source={id:'test',revision:3,payload:{name:'测试方案',notes:'浓度 1 mg'}}
  const live=noteEditor({note,data:{},change:()=>{},toast:s=>{throw Error(s)},protocols:[source]})
  const find=s=>live.view.querySelector(s)
  const insert=key=>{const menu=find('.nf-insert');menu.value=key;menu.onchange()}
  live.view.hidden=true
  document.body.append(live.view)
  try{
    note.setSelectionRange(3,3)
    insert('day')
    insert('table')
    find('.nf-insertion button').click()
    if(live.view.querySelectorAll('td').length!==12)throw Error('Table not shown')
    const pick=live.view.querySelectorAll('td')[3]
    pick.click()
    const at=note.selectionStart
    note.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText'}))
    note.setRangeText('3.5',at,at,'end')
    note.dispatchEvent(new InputEvent('input',{inputType:'insertText'}))
    if(live.view.querySelectorAll('td')[3].textContent!=='3.5')throw Error('Cell edit lost')
    note.setSelectionRange(note.value.length,note.value.length)
    insert('protocol')
    find('.nf-insertion button').click()
    if(live.patch().protocolLinks?.[0]?.revision!==3||!note.value.endsWith(source.payload.notes))throw Error('Protocol not inserted')
    find('.nf-action').click()
    if(live.patch().protocolLinks||live.invalid()||!note.value.includes('3.5'))throw Error('Protocol undo failed')
    if(!richMap(live.export('测试',''), '测试\n\n\n'+note.value))throw Error('Invalid export')
  }finally{live.view.remove()}
}
