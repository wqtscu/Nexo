import {$,esc,on,button,call,modal,toast} from './shell.js'
const types={cycling:'循环性能',cycling_ce:'循环与库仑效率',rate:'倍率性能',gcd:'恒流充放电',cv:'循环伏安',nyquist:'奈奎斯特图',bode_phase:'波特相位图',bode_magnitude:'波特幅值图'}
// A catalog entry supplies layout and typography. Show experiment provenance separately.
export function plotGallery(cards,run,back){
 const dialog=modal('图形模板','<div class="actions">'+button('galleryBack','返回绘图示例','back')+'<input class="field" id="galleryQuery" aria-label="搜索模板" placeholder="按图型、期刊或 DOI 搜索"></div>'+
  '<p class="meta">每个模板在新聊天中绘制。图形样式和示例数据分别标明来源，请勿将示例值当作原论文的测量值。</p><div class="pgList"></div>')
 const list=$('.pgList',dialog),q=$('#galleryQuery',dialog)
 on('#galleryBack',back)
 for(const item of cards.filter(x=>x.recipe)){
  const label=[item.journal,item.year,item.figure?'图 '+item.figure+(item.panel||''):''].filter(Boolean).join(' · ')
  const node=document.createElement('article')
  node.innerHTML='<strong>'+esc(label)+'</strong><img alt="'+esc(types[item.plotType]||item.plotType)+'"><details><summary>来源与数据</summary><div class="meta">'+
   [item.paperTitle,item.doi,item.dataLabel,item.sample,item.dataSource].filter(Boolean).map(esc).join('<br>')+'</div></details>'+button('pg-'+esc(item.id),'试绘 '+(types[item.plotType]||item.plotType),'chart')
  list.append(node)
  node.dataset.query=[label,item.plotType,types[item.plotType],item.doi,item.paperTitle,item.sample,item.id].join(' ').toLowerCase()
  on($('button',node),()=>{dialog.close();return run(item)})
  call('windows.templateImage',{cardId:item.id}).then(({mime,base64})=>{
   if(node.isConnected)$('img',node).src='data:'+mime+';base64,'+base64
  }).catch(e=>{if(node.isConnected)toast(e.message)})
 }
 q.oninput=()=>{for(const child of list.children)child.hidden=!child.dataset.query.includes(q.value.trim().toLowerCase())}
 q.focus()
}

export function templateAdvice(session,apply,back){
 const data=session?.datasets||[]
 const p=modal('按研究问题推荐图形',
  '<label class="group">想用图解释什么问题？<textarea rows="3" maxlength="2000" id="adviceText" class="field" placeholder="例如，比较几个组的分布和离群点"></textarea></label>'+
  '<p class="meta">'+(data.length?'当前聊天 · '+data.slice(0,8).map(d=>esc(d.title)).join('、')+'。将发送最多 8 份数据的名称、类型、能力和每份前 32 个字段的信息。':'当前没有选定数据，应用建议时将在新聊天里使用公开示例。')+
  ' 推荐会将问题和模板目录发送给已配置的云端模型。</p>'+
  '<div class="actions">'+button('adviceBack','返回')+button('getAdvice','同意并获取建议',null,'primary')+'</div><div id="adviceCards"></div>')
 const input=$('#adviceText',p),cards=$('#adviceCards',p),start=$('#getAdvice',p)
 on('#adviceBack',back)
 input.focus()
 input.oninput=()=>cards.replaceChildren()
 on(start,async()=>{
  const text=input.value.trim()
  if(!text)throw Error('请先描述研究问题。')
  start.disabled=input.disabled=true
  cards.textContent='正在匹配图形模板…'
  try{
   const reply=await call('recommendTemplates',{text,id:session?.id,confirmed:true})
   if(!cards.isConnected||!p.open)return
   cards.replaceChildren()
   const note=document.createElement('p')
   note.textContent=reply.note||(!reply.recommendations.length?'没有合适的模板，请补充想展示的变量。':'')
   cards.append(note)
   for(const item of reply.recommendations){
    const section=document.createElement('section')
    section.className='group'
    section.innerHTML='<strong>'+esc(item.title)+'</strong><p>'+esc(item.reason)+'</p><p class="meta">'+
     (data.length?'应用时将带着当前数据进入普通联网聊天绘图，可能再次使用模型额度。':'使用模板的示例数据试绘，不代表原论文的测量结果。')+
     '</p><button class="btn">'+(data.length?'确认在当前聊天绘图':'新建示例图')+'</button>'
    on($('button',section),async()=>{
     if(text!==input.value.trim())throw Error('问题已变化，请重新推荐')
     p.close()
     await apply({choice:item.id,text,datasetIds:data.map(d=>d.id),confirmed:true})
    })
    cards.append(section)
   }
  }catch(error){cards.replaceChildren();throw error}
  finally{start.disabled=input.disabled=false}
 })
}
