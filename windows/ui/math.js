// Parse delimiters before splitting table cells. In particular, the vertical
// bar in a conditional probability and the bars in \left| ... \right| are TeX.
const pairs={'$':'$','$$':'$$','\\(':'\\)','\\[':'\\]'}
const limit=8192
export function texAt(text,start) {
  const ch=text[start]
  if(ch!=='$'&&ch!=='\\')return null
  const left=ch==='$'&&text[start+1]!=='$'?'$':text.slice(start,start+2)
  const right=pairs[left]
  if(!right)return null
  if(ch==='$' && (text[start-1]==='$' || text[start+left.length]==='$'))return null
  const offset=start+left.length
  if(left==='$' && /\s/.test(text[offset]))return null
  for(let i=offset;i<Math.min(text.length,offset+limit);i++){
    if(text.startsWith(right,i)){
      // Avoid pairing dollar amounts such as "$20 and $40".
      if(left==='$' && (/\s/.test(text[i-1])||/[0-9$]/.test(text[i+1])))return null
      const body=text.slice(offset,i)
      if(!body.trim())return null
      return {left,body,right,end:i+right.length}
    }
    // A second opening token invalidates the first one. Incomplete streamed
    // replies with many openers should not rescan the entire remaining line.
    if(ch==='\\'&&text.startsWith(left,i))return null
    if(text[i]==='\\')i++
    else if(text.charCodeAt(i)===96||text[i]==='\n')break
  }
  return null
}

export function texBlock(lines,start) {
  const first=lines[start].trim()
  const left=first.slice(0,2)
  if(left!=='$$'&&left!=='\\[')return null
  const right=pairs[left]
  const one=texAt(first,0)
  if(one)return one.end===first.length?{...one,next:start+1}:null
  // An unmatched delimiter must never consume a later code block or answer.
  let length=0
  for(let i=start+1;i<lines.length;i++){
    const line=lines[i]
    length+=line.length+1
    if(length>limit || /^(?:#{1,6}\s|~{3}|[\x60]{3})/.test(line.trimStart()))break
    if(line.trimStart().startsWith(left)&&line.trim()!==right)break
    if(line.trimEnd().endsWith(right)){
      const body=lines.slice(start,i+1).join('\n').trim().slice(2,-2)
      if(!body.trim())return null
      return {left,right,body,next:i+1}
    }
  }
  return null
}

export function texHTML({left,body,right},esc,display=false) {
  const raw='<span class="rp-tex-raw">'+esc(left)+'<span class="rp-tex-source">'+esc(body)+'</span>'+esc(right)+'</span>'
  if(display)return '<section class="rp-formula rp-display"><div class="rp-equation" tabindex="0" role="region" aria-label="公式，可横向滚动">'+
    raw+'</div><button type="button" class="rp-copy" data-copy="tex" aria-live="polite">复制 LaTeX</button></section>'
  return '<button type="button" class="rp-formula rp-inline" data-copy="tex" title="复制 LaTeX">'+raw+
    '<span class="rp-tex-state" aria-live="polite"></span></button>'
}

export function tableText(cell) {
  if(!cell.querySelector('.rp-formula'))return cell.textContent
  const copy=cell.cloneNode(true)
  for(const formula of copy.querySelectorAll('.rp-formula')){
    formula.replaceWith(formula.querySelector('.rp-tex-raw').textContent)
  }
  return copy.textContent
}

// Render trusted library DOM into detached nodes after the source is already
// readable. If loading or parsing fails, the original TeX stays visible.
let renderer
async function renderBatch(nodes){
  let renderFormula
  try{
    renderer??=import('./math-render.js')
    renderFormula=(await renderer).renderFormula
  }catch{return}
  let frame=performance.now()
  for(const formula of nodes){
    if(!formula.isConnected)continue
    const raw=formula.querySelector('.rp-tex-raw')
    if(!raw||raw.hidden)continue
    const tex=raw.querySelector('.rp-tex-source').textContent.trim()
    const output=document.createElement('span')
    output.className='rp-tex-rendered'
    if(renderFormula(tex,formula.classList.contains('rp-display'),output)){
      raw.after(output)
      raw.hidden=true
    }
    if(performance.now()-frame>10){
      await new Promise(resolve=>requestAnimationFrame(resolve))
      frame=performance.now()
    }
  }
}

export function bindMath(){
  const selector='.rp-body .rp-formula'
  const schedule=nodes=>{if(nodes.size)renderBatch(nodes).catch(()=>{})}
  const observer=new MutationObserver(records=>{
    const nodes=new Set()
    for(const record of records){
      for(const node of record.addedNodes){
        if(node.nodeType!==1||node.classList.contains('rp-tex-rendered'))continue
        if(node.matches(selector))nodes.add(node)
        for(const formula of node.querySelectorAll(selector))nodes.add(formula)
      }
    }
    schedule(nodes)
  })
  observer.observe(document.body,{childList:true,subtree:true})
  schedule(new Set(document.querySelectorAll(selector)))
}
