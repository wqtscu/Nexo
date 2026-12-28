import {texAt,texBlock,texHTML,bindMath,tableText} from './math.js'

// A deliberately small Markdown dialect. Only static tags and classes are emitted.
// Every model-supplied string is escaped as text, including code and language labels.
function inline(value, esc) {
  const tokens = /\\([\\|`*$])|`([^`\n]+)`|\*\*([^*\n]+)\*\*|\\(?=[\[(])|\$/g
  let html = '', offset = 0, m
  while ((m=tokens.exec(value))) {
    html+=esc(value.slice(offset,m.index))
    if(m[1])html+=esc(m[1])
    else if(m[2])html+='<code>'+esc(m[2])+'</code>'
    else if(m[3])html+='<strong>'+inline(m[3],esc)+'</strong>'
    else {
      const math=texAt(value,m.index)
      if(math){
        html+=texHTML(math,esc)
        tokens.lastIndex=math.end
      }else html+=esc(m[0])
    }
    offset=tokens.lastIndex
  }
  return html+esc(value.slice(offset))
}

function cells(line) {
  if (!line?.includes('|')) return null
  const text = line.trim()
  const parts = []
  let field = '', code = false, borders = 0, end = false
  for (let i=0;i<text.length;i++) {
    const ch=text[i]
    end=false
    const formula=!code&&texAt(text,i)
    if(formula){
      field+=text.slice(i,formula.end)
      i=formula.end-1
      continue
    }
    if (ch==='\\' && i+1<text.length) {
      const next=text[++i]
      field+=next==='|' ? '|' : ch+next
    } else if (ch==='`') {
      code=!code
      field+=ch
    } else if (ch==='|' && !code) {
      if (i>0) parts.push(field.trim())
      borders++
      field=''
      end=true
    } else field+=ch
  }
  if (!end) parts.push(field.trim())
  return borders && parts.length ? parts : null
}
function alignment(line) {
  if (!line || !line.includes('-') || !/^[ \t:|-]+$/.test(line)) return null
  const cols=cells(line)
  if (!cols || !cols.every(v=>/^:?-+:?$/.test(v))) return null
  return cols.map(v=>v.endsWith(':') ? (v.startsWith(':')?'center':'right') : 'left')
}
function copyButton(kind,title) {
  return '<button type="button" class="rp-copy" data-copy="'+kind+'" aria-live="polite">'+title+'</button>'
}
export function codeBlock(label,source,esc) {
  return '<section class="rp-block rp-code"><div class="rp-head"><span>'+
    esc(/^[a-zA-Z0-9_+#.-]{1,32}$/.test(label)?label:'代码')+'</span>'+copyButton('code','复制代码')+
    '</div><pre tabindex="0"><code>'+esc(source)+'</code></pre></section>'
}
function table(rows,align,esc) {
  const row = (values,heading=false) => {
    const tag=heading?'th':'td'
    return '<tr>'+values.map((value,i)=>'<'+tag+(heading?' scope="col"':'')+' class="rp-'+align[i]+'">'+inline(value,esc)+'</'+tag+'>').join('')+'</tr>'
  }
  return '<section class="rp-block rp-table"><div class="rp-head"><span>'+ (rows.length-1)+' 行 · '+align.length+' 列</span>'+
    copyButton('table','复制 TSV')+'</div><div class="rp-scroll" tabindex="0" role="region" aria-label="表格，可横向滚动">'+
    '<table><thead>'+row(rows[0],true)+'</thead><tbody>'+rows.slice(1).map(values=>row(values)).join('')+'</tbody></table></div></section>'
}
const fence=/^ {0,3}(`{3,}|~{3,})(.*)$/
const heading=/^ {0,3}(#{1,6})[ \t]+(.+)$/
const bullet=/^ {0,3}[-*+][ \t]+(.+)$/
export function replyHTML(value,esc) {
  const lines=String(value??'').replace(/\r\n?/g,'\n').split('\n')
  const blocks=[]
  let i=0, paragraph=[]
  function flush() {
    if (!paragraph.length) return
    blocks.push('<p>'+paragraph.map(line=>inline(line,esc)).join('\n')+'</p>')
    paragraph=[]
  }
  while (i<lines.length) {
    const line=lines[i++]
    if (!line.trim()) {flush();continue}
    const formula=texBlock(lines,i-1)
    if(formula){
      flush()
      blocks.push(texHTML(formula,esc,true))
      i=formula.next
      continue
    }
    const open=fence.exec(line)
    if (open) {
      flush()
      const code=[]
      let closed=false
      const label=open[2].trim().split(/\s+/,1)[0]
      while (i<lines.length) {
        const raw=lines[i++]
        const end=fence.exec(raw)
        if (end && end[1][0]===open[1][0] && end[1].length>=open[1].length && !end[2].trim()) {closed=true;break}
        code.push(raw)
      }
      if(closed&&label==='math'&&code.length){
        blocks.push(texHTML({left:line+'\n',body:code.join('\n'),right:'\n'+lines[i-1]},esc,true))
        continue
      }
      blocks.push(codeBlock(label,code.join('\n'),esc))
      continue
    }
    const title=heading.exec(line)
    if (title) {
      flush()
      const tag='h'+title[1].length
      blocks.push('<'+tag+'>'+inline(title[2],esc)+'</'+tag+'>')
      continue
    }
    const align=alignment(lines[i])
    const header=align && cells(line)
    if (header && header.length===align.length) {
      flush()
      i++
      const rows=[header]
      while (i<lines.length && !fence.test(lines[i])) {
        const values=cells(lines[i])
        if (!values || values.length!==align.length) break
        rows.push(values)
        i++
      }
      blocks.push(table(rows,align,esc))
      continue
    }
    const item=bullet.exec(line)
    if (item) {
      flush()
      const items=[inline(item[1],esc)]
      while (i<lines.length && bullet.test(lines[i])) items.push(inline(bullet.exec(lines[i++])[1],esc))
      blocks.push('<ul><li>'+items.join('</li><li>')+'</li></ul>')
      continue
    }
    paragraph.push(line)
  }
  flush()
  if (!blocks.length) return ''
  return '<div class="rp-body">'+blocks.join('')+'</div>'
}

// Pasting untrusted model output into a spreadsheet must not activate formulas.
// Preserve signed numeric observations, including scientific notation.
export function tsvCell(text) {
  const value=text.replace(/[\t\r\n\u0000]+/g,' ')
  const trimmed=value.trim()
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return value
  return /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(value) ? "'"+value : value
}
function copiedText(block,kind) {
  if (kind==='tex') return block.querySelector('.rp-tex-source').textContent.trim()
  if (kind==='code') return block.querySelector('pre code').textContent
  return Array.from(block.querySelectorAll('tr'),row=>
    Array.from(row.cells,cell=>tsvCell(tableText(cell))).join('\t')).join('\n')
}
export async function write(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text);return true } catch { /* HTML host may deny clipboard permissions. */ }
  }
  const input=document.createElement('textarea')
  const active=document.activeElement
  input.className='rp-plain-copy'
  input.value=text
  input.readOnly=true
  const owner=active?.closest?.('dialog[open]')||document.body
  owner.append(input)
  try {
    input.focus({preventScroll:true})
    input.select()
    return document.execCommand('copy')
  } finally {
    input.remove()
    active?.focus({preventScroll:true})
  }
}
export function bindReplyCopy() {
  bindMath()
  document.addEventListener('click',async event=>{
    const button=event.target.closest?.('.rp-body button[data-copy]')
    if (!button || button.disabled || !event.isTrusted) return
    const block=button.closest('.rp-block,.rp-formula')
    const kind=button.dataset.copy
    if (!block || !['table','code','tex'].includes(kind)) return
    const message=button.querySelector('.rp-tex-state')||button
    const title=message.textContent
    button.disabled=true
    let ok=false
    try { ok=await write(copiedText(block,kind)) } catch { /* Keep the text selectable. */ }
    message.textContent=ok?'已复制':'请手动复制'
    setTimeout(()=>{message.textContent=title;button.disabled=false},1500)
  })
}
