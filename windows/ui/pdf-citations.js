// Only navigate within the already verified PDF. No annotation action enters the webview.
function localLink(a){
 return a?.subtype==='Link'&&a.dest!=null&&!a.url&&!a.unsafeUrl&&!a.action&&!a.actions&&!a.attachment&&
   !a.setOCGState&&!a.resetForm&&!a.newWindow&&!a.hidden&&!a.noView
}
export async function citationTarget(doc,annotation){
 if(!localLink(annotation))return null
 let dest=annotation.dest
 if(typeof dest==='string'&&dest.length>0&&dest.length<=1024)dest=await doc.getDestination(dest)
 if(!Array.isArray(dest)||dest.length>6)return null
 const [ref,fit,left,top]=dest
 let index=ref
 if(ref&&Number.isSafeInteger(ref.num)&&ref.num>0&&Number.isSafeInteger(ref.gen)&&ref.gen>=0)
  index=await doc.getPageIndex(ref)
 if(!Number.isSafeInteger(index)||index<0||index>=doc.numPages)return null
 if(!['XYZ','Fit','FitB','FitH','FitV','FitBH','FitBV','FitR'].includes(fit?.name))return null
 const x=['XYZ','FitR','FitV','FitBV'].includes(fit.name)?left:null
 const y=['FitH','FitBH'].includes(fit.name)?left:fit.name==='XYZ'?top:fit.name==='FitR'?dest[5]:null
 return {page:index+1,x:Number.isFinite(x)?x:null,y:Number.isFinite(y)?y:null}
}

export function citationBounds(vp,rect){
 if(!Array.isArray(rect)||rect.length!==4||!rect.every(Number.isFinite))return null
 const [x1,y1]=vp.convertToViewportPoint(rect[0],rect[1])
 const [x2,y2]=vp.convertToViewportPoint(rect[2],rect[3])
 const left=Math.max(0,Math.min(x1,x2)),top=Math.max(0,Math.min(y1,y2))
 const width=Math.min(vp.width,Math.max(x1,x2))-left,height=Math.min(vp.height,Math.max(y1,y2))-top
 if(!(width>0&&height>0&&width*height<vp.width*vp.height*.12))return null
 return {left,top,width,height}
}

export async function citationButtons({page,vp,box,doc,live,navigate,failed,label}){
 const annotations=await page.getAnnotations({intent:'display'})
 if(!live())return
 const controls=document.createDocumentFragment()
 for(const a of annotations.slice(0,500)){
  if(!localLink(a))continue
  const rect=citationBounds(vp,a.rect)
  if(!rect)continue
  const link=document.createElement('button')
  link.type='button';link.className='pdf-jump'
  link.title=label;link.setAttribute('aria-label',label)
  for(const [key,value] of Object.entries(rect))link.style[key]=value+'px'
  link.onclick=async()=>{
   if(!live()||link.disabled)return
   link.disabled=true
   try{
    const target=await citationTarget(doc,a)
    if(!live())return
    if(target)await navigate(target)
    else failed()
   }catch{if(live())failed()}
   finally{link.disabled=false}
  }
  controls.append(link)
 }
 box.append(controls)
}
