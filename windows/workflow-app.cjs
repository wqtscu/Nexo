'use strict'
const c=require('../app/workflows/contract.cjs')
const open=new WeakSet()

// The main window selects a saved workflow, never a URL, command or login.
// Only the native view may consume the temporary service credentials.
async function preview(h,p,host){
 if(typeof host!=='function'||open.has(h))throw Error('本机应用已打开或窗口不可用')
 open.add(h)
 let app
 try{
  let target,digest
  if(Object.hasOwn(p,'workflow')){
   c.keys(p,['workflow'],'已发布工作流')
   const workflow=c.ref(p.workflow)
   target={workflow}
   digest=workflow.digest
  }else{
   c.keys(p,['id','revision'],'工作流草稿')
   const {id,revision}=p
   if(typeof id!=='string'||!id||id.length>160||!Number.isSafeInteger(revision)||revision<1)
    throw Error('请先保存工作流草稿')
   const draft=await h.marketReadDraft({id})
   if(draft.id!==id||draft.revision!==revision||draft.workflow.interface!=='gradio')
    throw Error('草稿已更新，请重新打开预览')
   digest=c.refOf(draft.workflow).digest
   target={id,revision}
  }
  app=await h.marketLaunchApp(target)
  const port=typeof app.url==='string'&&/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(app.url)?.[1]
  if(!port||Number(port)>65535||Number(port)===80||app.digest!==digest||
     typeof app.password!=='string'||!c.hashPattern.test(app.password))
   throw Error('无法确认本机应用，请重新打开')
  const reply=await host('workflowApp',{url:app.url,password:app.password})
  if(reply?.closed!==true)throw Error('本机应用无法加载，请重新打开')
  return {closed:true}
 }finally{
  try{if(app)await h.marketStopApp({digest:app.digest})}
  finally{open.delete(h)}
 }
}
module.exports={preview}
