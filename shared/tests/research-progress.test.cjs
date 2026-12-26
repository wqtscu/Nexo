'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {install}=require('../../app/research/knowledge-service.cjs');
const {compose}=require('../../app/research/research-progress.cjs');
const {conversation}=require('../../app/agent/agent-context.cjs');

// Simulated longitudinal study. Different lots, unmatched controls and repeat
// observations deliberately do not support a general causal conclusion.
function fixture(t){
 const base=path.resolve(__dirname,'../../build');
 fs.mkdirSync(base,{recursive:true});
 const root=fs.mkdtempSync(path.join(base,'progress-'));
 const project={id:'cycling',name:'正极材料循环稳定性（模拟）',folders:[]};
 const other={id:'coating',name:'正极材料涂层（模拟）',folders:[]};
 const chats=[
  {id:'meeting',researchProjectId:project.id,title:'第 8 周 · 复盘',messages:[{id:'msg',role:'user',createdAt:1,text:'复核不同批次的涂层对照，补齐环境温度记录。'}]},
  {id:'elsewhere',researchProjectId:other.id,title:'第 8 周 · 复盘',messages:[{id:'other',role:'user',text:'不同项目的未发布结果'}]},
  {id:'dots',dotThread:true,messages:[]}
 ];
 const graph={records:[{id:'lot-B',name:'B 批试片 25 °C 循环',date:'2026-04-23',sample:'B-03',revision:1,
  notes:'每组 3 个独立电芯，按各自第 3 圈放电容量归一。B-03 有一次温控中断。'}],
 datasets:[{id:'B3',name:'B-03-cycle.csv',linkedRecords:[],revision:1,rows:100,fields:['cycle','capacity_mAh','T_C']}]};
 let offline=false;
 const handlers={folderProjects:async()=>({projects:[project,other]}),notebookProjectGraph:async({project_id})=>{
  if(offline)throw Error('本地记录暂不可读');
  assert.equal(project_id,project.id);
  return graph;
 }};
 const service=install({handlers,sessions:()=>chats,getRoot:()=>root,authRoot:root,publicSession:s=>s});
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true})});
 const call=(action,p={})=>handlers.researchSpace({action,...p});
 const run=async(action,p={})=>call(action,{space:(await call('spaces')).spaces[0].id,...p});
 const ask=async(text,s=chats.at(-1))=>(await service.command(s,text))?.messages.at(-1);
 return {run,ask,graph,chats,project,other,disconnect:value=>{offline=value}};
}
test('meeting brief uses explicit links, tracks conflicts, actions, revisions and source integrity',async t=>{
 const {run,project,ask,graph,chats}=fixture(t);
 const q=await run('save',{kind:'question',projectId:project.id,title:'涂层能否改善百圈容量保持率？'});
 const about=[{relation:'about',target:q.id}];
 const h=await run('save',{kind:'hypothesis',title:'25 °C 同批次内涂层组保持率更高',links:about});
 const {id}=await run('follow',{progress:true,mode:'review',focus:q.id});
 const view=()=>run('progress',{mode:'review',id:q.id}),check=()=>run('run',{id});
 await check();assert.equal((await run('dots')).activity.length,0);
 const attach={mode:'project',sourceId:project.id};
 const row=(await run('entries',attach)).items.find(x=>x.id==='lot-B');
 await run('save',{kind:'evidence',title:'A 批涂层组 94.3%、93.9%、94.1%，对照组 91.7%、92.0%、91.8%',
  source:'模拟 A 批 25 °C，100 圈汇总表，n=3/组',links:[{relation:'supports',target:h.id}]});
 const negative={kind:'evidence',title:'B 批出现反例，B-03 温控中断，待复测',attachment:{...attach,...row},links:[{relation:'opposes',target:h.id}]};
 await run('save',negative);
 await run('save',{kind:'decision',title:'暂不合并批次',body:'温控条件尚未核齐，各批次分开报告。',links:about});
 await run('save',{kind:'failure',title:'B-03 温控偏离设定值',body:'第 52 至 54 圈探头位置松动，实际电芯温度未知。',links:about});
 const plan=await run('save',{kind:'verification',title:'核对温度探头校准日志',assignee:'值班同学',due:'2026-05-07',links:about});
 await check();await check();
 const activity=(await run('dots')).activity;
 assert.equal(activity.length,1);assert.equal(activity[0].items.length,5);
 assert.match(activity[0].message,/反对证据/);
 let brief=await view();
 assert.equal(brief.brief[0].support,1);assert.equal(brief.brief[0].against,1);
 assert.match(brief.brief[0].next,/相反证据/);
 assert.match(brief.next.join(),/温度探头/);
 const early=compose({title:q.title,rows:[q,plan],now:new Date(2026,4,7,23)});
 const late=compose({title:q.title,rows:[q,plan],now:new Date(2026,4,8,0)});
 assert.equal(early.items[1].overdue,false);assert.equal(late.items[1].overdue,true);
 assert.notEqual(early.items[1].version,late.items[1].version);
 await assert.rejects(run('save',{...plan,status:'reviewed'}),/核查结果/);
 await assert.rejects(run('save',{...plan,due:'2026-02-30'}),/日期/);
 await run('save',{...plan,status:'reviewed',outcome:'日志缺少中断时段，无法确认，需独立复测。'});
 assert.equal((await view()).items.find(x=>x.id===plan.id).open,false);
 const answer=await ask('/组会 '+project.name);
 assert.match(answer.text,/暂不合并批次/);assert.match(answer.text,/独立复测/);
 assert.match(answer.text,/B-03 温控/);assert.doesNotMatch(answer.text,/未发布结果/);
 assert.deepEqual(answer.chatSources.map(x=>x.id),['meeting']);
 assert.deepEqual(conversation(chats.at(-1)),[]);
 graph.records[0].revision++;graph.records[0].notes+='记录修订：传感器校准未完成。';
 await assert.rejects(run('save',negative),/来源已经更新/);
 await check();brief=await view();
 assert.equal(brief.brief[0].against,0);assert.equal(brief.brief[0].stale,1);
 assert.equal((await run('dots')).activity[0].items.some(x=>x.status==='来源已更新'),true);
 await run('save',{...h,title:'限定温度记录完整的配对样本'});
 brief=await view();assert.equal(brief.brief[0].stale,2);assert.equal(brief.brief[0].support,0);
 const ok=brief.items.find(x=>x.kind==='evidence'&&x.rechecks.length),stale=brief.items.find(x=>x.kind==='evidence'&&!x.rechecks.length);
 const confirm={id:ok.id,version:ok.revision,target:h.id,targetVersion:2,confirm:true};
 await assert.rejects(run('recheck',{...confirm,id:stale.id,version:stale.revision}),/来源已变化/);
 await assert.rejects(run('recheck',{...confirm,targetVersion:1}),/新版/);
 await run('recheck',confirm);
 brief=await view();assert.equal(brief.brief[0].stale,1);assert.equal(brief.brief[0].support,1);
 assert.equal((await run('history',{id:ok.id})).versions.length,2);
});
test('project changes survive failed reads, no duplicate notices, never infer a link from names',async t=>{
 const {run,graph,project,disconnect,ask,chats}=fixture(t);
 const args={mode:'project',sourceId:project.id,progress:true};
 const {id}=await run('follow',args);
 const check=()=>run('run',{id}),activity=async()=>(await run('dots')).activity;
 await assert.rejects(run('follow',args),/已有/);
 const initial=(await run('dots')).tasks[0];
 const view=()=>run('progress',{mode:'project',id:project.id});
 assert.match((await view()).next.join(),/尚未关联/);
 await ask('/组会',chats[0]);await check();assert.equal((await activity()).length,0);
 graph.datasets[0].linkedRecords=['lot-B'];await check();
 assert.equal((await activity()).length,1);assert.equal((await activity())[0].items.length,2);
 assert.doesNotMatch((await view()).next.join(),/尚未关联/);
 disconnect(true);await check();await check();
 assert.equal((await activity()).length,2);assert.match((await activity())[0].message,/未完成/);
 assert.equal((await activity())[0].items.length,0);
 graph.datasets[0].analysisVersions=[['retention',1]];disconnect(false);await check();await check();
 assert.equal((await activity()).length,3);assert.match((await activity())[0].message,/已恢复/);
 assert.equal((await activity())[0].items.length,1);
 await run('toggle',{id,version:initial.version});
 graph.datasets[0].linkedRecords=[];graph.datasets[0].folderRecords=['lot-B'];
 await check();assert.equal((await activity()).length,3);
 await run('toggle',{id,version:initial.version+1});await check();
 assert.equal((await activity()).length,4);
 assert.match((await view()).items.find(x=>x.kind==='dataset').detail,/经文件夹关联/);
 project.archived=true;await assert.rejects(view(),/可见范围/);await check();
 assert.match((await activity())[0].message,/未完成/);assert.doesNotMatch(JSON.stringify(await activity()),/B-03|温控/);
 await assert.rejects(run('entries',{mode:'chat',sourceId:'meeting'}),/不可用/);
 await run('unfollow',{id,version:initial.version+2,confirm:true});assert.equal((await run('dots')).tasks.length,0);
});
test('read boundaries, local-only chat, exact disambiguation and independent projects',async t=>{
 const {run,project,ask,chats}=fixture(t);
 assert.match((await ask('/组会 正极材料')).text,/多个/);
 assert.match((await ask('准备组会',chats[0])).text,/B-03/);
 assert.match((await ask('/研究进展 根本不存在的项目')).text,/未找到/);
 assert.equal(await ask('帮我准备组会中的三张图并计算平均值'),undefined);
 assert.match((await ask('/组会',{messages:[],databaseContext:{snapshot:{project}}})).text,/未扩展/);
 const space=(await run('createSpace',{kind:'group',name:'联合复测（模拟）'})).id;
 await assert.rejects(run('progress',{mode:'project',space,id:project.id}),/本机个人/);
 await assert.rejects(run('follow',{mode:'project',space,sourceId:project.id,progress:true}),/个人空间/);
 await assert.rejects(run('save',{kind:'question',space,projectId:project.id,title:'私有实验'}),/个人/);
 const q=await run('save',{kind:'question',title:'B 批复测'});
 await run('save',{kind:'evidence',source:'模拟周记',title:'记录条件变化',links:[{relation:'opposes',target:q.id}]});
 const b=await run('progress',{mode:'review',id:q.id});assert.equal(b.brief[0].against,1);
 assert.doesNotMatch((await ask('/组会 '+project.name)).text,/记录条件变化/);
});
test('project and question follows require an explicit target, never silently re-enable',async t=>{
 const {run,ask,project,chats}=fixture(t);
 assert.match((await ask('持续跟进这个项目')).text,/尚未创建/);
 assert.match((await ask('/跟进项目 正极材料')).text,/未找到/);
 assert.match((await ask('跟进当前项目',{...chats[0],agentPermission:'read_only'})).text,/只读/);
 assert.equal((await run('dots')).tasks.length,0);
 assert.match((await ask('每天跟进这个项目',chats[0])).text,/每天检查/);
 assert.match((await ask('/跟进项目 '+project.name)).text,/未重复/);
 const [task]=(await run('dots')).tasks;
 assert.equal(task.interval,1440);
 await run('toggle',{id:task.id,version:task.version});
 assert.match((await ask('跟进当前项目',chats[0])).text,/已暂停/);
 const q=await run('save',{kind:'question',title:'批次差异复核'});
 assert.match((await ask('/跟进问题 '+q.title)).text,/已添加/);
 const topic=(await run('dots')).tasks.find(x=>x.focus===q.id);
 assert.equal(topic.mode,'review');
 assert.equal(await ask('不要跟进当前项目'),undefined);
});
test('a question raised in a project conversation retains its message and project without merging a similar title',async t=>{
 const {ask,chats,run,project}=fixture(t);
 const source=chats[0];
 const saved=await ask('/研究问题 如何区分批次漂移与温度偏差？',source);
 assert.match(saved.text,/关联项目/);
 const board=await run('dots'),q=board.objects.find(x=>x.kind==='question');
 assert.equal(q.origin.projectId,project.id);
 assert.equal(q.origin.id,source.messages.at(-2).id);
 assert.equal((await run('inspect',{id:q.id})).status,'matched');
 const meeting=await ask('/组会 '+project.name);
 assert.match(meeting.text,/批次漂移/);
 assert.deepEqual(meeting.chatSources.map(x=>x.id),[source.id]);
 const scope=await run('progress',{mode:'review',id:q.id});
 assert.equal(scope.items[0].chatId,source.id);
 assert.equal(scope.items[0].status,'待复核');
 const latest=await ask('/研究动态');
 assert.ok(latest.knowledgeLocal);
});
