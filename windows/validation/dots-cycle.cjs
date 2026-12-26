'use strict'
// Offline, simulated longitudinal experiment. All requests go through the Windows method allowlist.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {isolatedStudio}=require('./isolated-studio.cjs')

const project='正极涂层循环复核（模拟）'
const title='25 °C 同批次涂层组的百圈容量保持率是否提高？'
const api=call=>{
 const space=(action,params={})=>call('researchSpace',{action,...params})
 async function ask(id,text){
  assert.equal(await space('localIntent',{text}),true,text)
  await call('chat',{id,text,references:[]})
  const answer=(await call('sessionGet',{id})).messages.at(-1)
  assert(answer.knowledgeLocal&&answer.role==='assistant',text)
  return answer
 }
 return {space,ask}
}
async function main(){
 const {qa,run}=await isolatedStudio('dots')
 try{
  const saved=await run(async call=>{
   const {space,ask}=api(call)
   const {id:project_id}=await call('notebookProjectCreate',{name:project})
   const source=await call('researchCreateChat',{project_id})
   const other=await call('notebookProjectCreate',{name:'正极涂层来料检验（模拟）'})
   const outside=await call('researchCreateChat',{project_id:other.id})
   await ask(outside.id,'/研究问题 来料批号能否对应膜厚偏差？')
   const dots=await space('dotThread')
   assert(dots.dotThread)
   assert.equal((await space('dotThread')).id,dots.id)
   assert.equal(await space('localIntent',{text:'帮我准备组会中的三张图并计算平均值'}),false)
   assert.equal(await space('localIntent',{text:'查本会话中循环数据的最小值'}),false)
   assert.match((await ask(source.id,'/研究问题 '+title)).text,/关联项目/)
   assert.match((await ask(source.id,'准备组会')).text,/百圈容量保持率/)
   assert.match((await ask(dots.id,'/组会 正极涂层')).text,/多个/)
   const initial=await space('dots')
   const question=initial.scopes.find(x=>x.mode==='review'&&x.title===title)
   assert(question)
   const home=initial.space
   const action=(name,p={})=>space(name,{space:home,...p})
   const follow='/跟进问题 '+title
   assert.equal(await space('localIntent',{text:follow}),true)
   assert.equal((await space('dots')).tasks.length,0,'checking a command must not create a task')
   await call('agentPermission',{id:dots.id,mode:'read_only'})
   assert.match((await ask(dots.id,follow)).text,/只读/)
   assert.equal((await space('dots')).tasks.length,0)
   await call('agentPermission',{id:dots.id,mode:'workspace'})
   assert.match((await ask(dots.id,follow)).text,/已添加跟进/)
   assert.match((await ask(dots.id,follow)).text,/未重复/)
   const board=await space('dots')
   assert.equal(board.tasks.length,1)
   const task=board.tasks[0]
   assert.equal(task.focus,question.id)
   assert.equal(board.activity.length,0)
   const links=[{relation:'about',target:question.id}]
   const h=await action('save',{kind:'hypothesis',title:'涂层组在同批次测量中保持率较高',links})
   for(const [relation,note] of [
    ['supports','A 批每组 3 只，涂层组均值 94.1%，对照组 91.8%'],
    ['opposes','B 批每组 3 只，涂层组均值 91.2%，对照组 91.6%，B-03 温控记录不完整']
   ])await action('save',{kind:'evidence',title:note,source:'模拟百圈放电容量除以第 3 圈容量',links:[{relation,target:h.id}]})
   await action('save',{kind:'failure',title:'B-03 的探头在第 52 圈松动',body:'夹持位置偏移，温度记录无法作为电芯实际温度。',links})
   await action('save',{kind:'decision',title:'温控核对前按批次分别报告',body:'环境条件未核实，不能合并不同批次推断涂层效果。',links})
   await action('save',{kind:'verification',title:'核对第 52 至 54 圈的温度日志',assignee:'测试负责人',links})
   const check=()=>action('run',{id:task.id})
   await check();await check()
   assert.equal((await space('dotCount')).count,1)
   const brief=await ask(dots.id,'/组会 '+project)
   for(const word of ['支持 1','反对 1','探头','温控核对','测试负责人'])assert(brief.text.includes(word),brief.text)
   assert.doesNotMatch(brief.text,/来料批号|膜厚偏差/)
   assert(brief.chatSources.some(x=>x.id===source.id))
   const link={id:dots.id,messageId:brief.id,sessionId:source.id}
   assert.equal((await call('chatSource',link)).id,source.id)
   await assert.rejects(call('chatSource',{...link,sessionId:outside.id}))
   await assert.rejects(call('chatSource',{...link,artifactId:'unregistered'}))
   await assert.rejects(call('chatSource',{...link,fileId:'unknown',sessionId:''}))
   const event=(await space('dots')).activity[0]
   await action('seen',{id:event.id})
   assert.equal((await space('dotCount')).count,0)
   await action('toggle',{id:task.id,version:task.version})
   await action('save',{kind:'decision',title:'补做同批次温控复测',body:'原始记录缺少独立温度通道，须复测。',links})
   await check()
   assert.equal((await space('dots')).activity.length,1)
   console.log('PASS offline matching, ambiguity, read-only boundary, linked project and question, evidence for and against, source checks and pause')
   return {home,link,task:task.id}
  })
  await run(async call=>{
   const {space,ask}=api(call)
   const {link,home,task:id}=saved
   assert.equal((await space('dotThread')).id,link.id)
   assert.equal((await call('chatSource',link)).id,link.sessionId)
   const action=(name,p={})=>space(name,{space:home,id,...p})
   const paused=(await space('dots')).tasks.find(x=>x.id===id)
   assert.equal(paused.enabled,false)
   await action('toggle',{version:paused.version})
   await action('run');await action('run')
   const board=await space('dots')
   assert.equal(board.activity.length,2)
   assert.equal((await space('dotCount')).count,1)
   assert.match((await ask(link.id,'/研究动态')).text,/温控复测/)
   const version=board.tasks.find(t=>t.id===id).version
   await assert.rejects(action('unfollow',{version}))
   await action('unfollow',{version,confirm:true})
   assert.equal((await space('dots')).tasks.length,0)
   assert.match((await ask(link.id,'/研究进展 '+title)).text,/温控复测/)
   console.log('PASS reopen, original chat, resume without duplicate events, confirmed removal retains evidence')
  })
 }finally{await fs.rm(qa,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1})
