'use strict'
// In-memory fixtures only. No runtime profile, credentials or Python required.
const assert=require('node:assert/strict')
const {createBroker}=require('../../app/agent/agent-permissions.cjs')
const {dispatch}=require('../protocol.cjs')
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')

async function approvals(){
 const session={id:'chat',agentRun:{status:'running'}}
 const broker=createBroker({save:async()=>{},emit:()=>{}})
 const handlers={agentApproval:broker.respond,sessionGet:()=>structuredClone(session)}
 const call=(method,params)=>dispatch(handlers,{method,id:'ui-1',params})
 const authorize=()=>broker.authorize(session,'run','run_table_code',{},new AbortController().signal,
  {singleDecision:true,scope:'仅限本轮',detail:'table.csv · model'})
 const first=authorize()
 const {pendingApproval:request}=await call('sessionGet',{id:'chat'})
 assert.equal(request.tool,'run_table_code')
 assert.equal(request.scope,'仅限本轮')
 assert.equal(request.detail,'table.csv · model')
 const respond=(decision,params={})=>call('agentApproval',{id:'chat',runId:'run',requestId:request.id,decision,...params})
 await assert.rejects(respond('allow_run'),/逐项确认/)
 await assert.rejects(respond('allow_once',{id:'other'}),/过期/)
 await respond('allow_once')
 await first
 assert(!session.pendingApproval)
 const next=authorize()
 await assert.rejects(respond('allow_once'),/过期/)
 const denied=assert.rejects(next,{code:'AGENT_PERMISSION_DENIED'})
 await respond('deny',{requestId:session.pendingApproval.id})
 await denied
 session.agentPermission='read_only'
 await assert.rejects(authorize(),{code:'AGENT_PERMISSION_DENIED'})
 assert(!session.pendingApproval)
}

async function run(){
 const {renderReply}=await import('../ui/scientific-evidence.js')
 const {replyHTML}=await import('../ui/reply.js')
 const answer='**结论**\n\n依据一\n\n依据二\n\n仍需验证'
 const render=(tableCalculation,text=answer)=>renderReply({text,tableCalculation},esc)
 const normal=replyHTML(answer,esc)
 assert.equal(render(),normal)
 assert.equal(render({method:'unknown'}),normal)
 const ticks=String.fromCharCode(96).repeat(3)
 const legacy='3 kg\n\n全表求和\n\ndata.csv\n\n'+ticks+'python\nreturn x.sum()\n'+ticks
 const original=render({datasetId:'dataset',usage:{prompt_tokens:11,completion_tokens:4,total_tokens:15}},legacy)
 assert(original.startsWith('<strong class="calcSummary">3 kg</strong>'))
 assert(original.includes('计算代码与数据来源')&&original.includes('合计 15 tokens')&&original.includes('return x.sum()'))
 assert(!render({datasetId:'dataset',usage:{total_tokens:15}},legacy).includes('tokens'))
 assert.equal(render({datasetId:'dataset'},'3'),replyHTML('3',esc))

 const injection='</code></pre></details><img src=x onerror=alert(1)><script>bad()</script>'
 const source='  # $x$ **method**\n'+ticks+'\n'+injection+'\n  return {"delta":x}\n'
 const selected={method:'isolated',attachmentId:'local-attachment',filename:'C:\\private\\[local](test).csv',
  rows:1200,attempts:2,sha256:'a'.repeat(64),model:'demo <model>',steps:'**mean** '+injection,
  scalars:{n:1200,delta:0.12345678912345,zero:0},bindings:{difference:'delta',change:'delta',zero:'zero'},
  review:'$raw$ '+injection,code:source,priorDesign:{claim:'unconfirmed'},crossCheck:{alternative:'discarded'},
  study:{trial:'draft-only'},path:'file:///secret',raw:'hidden-row'}
 const session=await dispatch({sessionGet:()=>({messages:[{text:answer,tableCalculation:selected}]})},
  {id:'ui-2',method:'sessionGet',params:{id:'chat'}})
 const html=renderReply(session.messages[0],esc)
 assert(html.startsWith(normal+'<details class="calcDetails"><summary>计算依据 · 1200 行</summary>'))
 assert.equal((html.match(/<details\b/g)||[]).length,3)
 assert(!/<details[^>]*\bopen\b|<(?:img|script|a|iframe|model)\b|rp-formula/i.test(html))
 assert(!/private|secret|unconfirmed|discarded|draft-only|hidden-row|local-attachment/.test(html))
 for(const item of ['[local](test).csv','模型 demo &lt;model&gt;','尝试次数 2','**mean** '+esc(injection),
  'change, difference → delta = 0.12345678912345','n = 1200','zero = 0','SHA-256 '+selected.sha256,
  '<details><summary>模型复核意见</summary><p>$raw$ '+esc(injection),'<details><summary>Python · 代码</summary>',
  '<code>'+esc(source)+'</code>','data-copy="code"'])assert(html.includes(item),item)
 assert(!html.includes('zero → zero'))
 const compared={programs:['a'.repeat(64),'b'.repeat(64)],selected:2,outcome:'reviewed',same:['change'],different:[]}
 const proof=(change={},attempts=2)=>render({...selected,attempts,crossCheck:{...compared,...change}})
 assert(proof().includes('已比对两份计算'))
 assert(!proof({},1).includes('已比对两份计算'))
 assert(!proof({same:[]}).includes('已比对两份计算'))
 assert(!proof({programs:Array(2).fill('a'.repeat(64))}).includes('已比对两份计算'))
 const conflict={outcome:'resolved',different:['rejected-value'],resolution:'hidden-alternative'}
 assert(proof(conflict).includes('已处理计算分歧'))
 assert(!/rejected-value|hidden-alternative|已比对两份计算/.test(proof(conflict)))
 assert(!proof({...conflict,resolution:''}).includes('已处理计算分歧'))
 assert(proof({outcome:'recomputed'},3).includes('已重新计算'))
 assert(!proof({outcome:'recomputed'},2).includes('已重新计算'))
 const minimal=render({method:'isolated',scalars:{x:0,y:NaN},bindings:{field:'missing'}},'{"x":0}')
 assert(minimal.includes('x = 0')&&minimal.includes('y = —')&&minimal.includes('field → missing = —'))
 assert(!/NaN|模型复核意见|Python|尝试次数|SHA-256/.test(minimal))

 const audit={rows:24,usedRows:19,selectedRows:22,missingRows:3,filteredRows:2}
 for(const [method,plan,proof,result] of [
  ['stratified',{group:{column:'group',values:['A','B']},strata:[{column:'site'}]},
   {sharedStrata:0,overall:{difference:2}},'共同层等权 无共同层'],
  ['paired',{unit:'unit',period:'period',condition:'batch',values:[0,1]},
   {proof:[{aLine:2,bLine:3,difference:-3}]},'原始行号 (A / B) 2 / 3 · B − A = -3'],
  ['holdout',{x:'x',split:{mode:'time',column:'t'}},{split:{cutoff:17}},'验证集 · [t] ≥ 17'],
  ['coincidence',{unit:'unit',period:'period',occasion:'time',threshold:5,high:'gt',minimumUnits:2},
   {sharedOccasions:3},'达到同步阈值 3']
 ]){
  const body=render({method,plan:{y:'response',...plan,filters:[{column:'x',op:'gte',value:0}]},audit,...proof,
   scalars:{usedRows:19},bindings:{count:'usedRows'},code:'ignored',review:'ignored'})
  assert(body.startsWith(normal)&&!body.includes('ignored'))
  for(const item of ['计算依据 · 24 行','[x] ≥ 0','有效记录 19','count → usedRows = 19',result])assert(body.includes(item),item)
 }
 const measured=render({rows:8,steps:['group_by(batch)'],grouped:true,values:{rate:50},
  metrics:[{key:'rate',op:'percent',source:'rows',left:{op:'count',matched:2,value:2,where:[['x','>',{column:'y'}]]},
   right:{op:'count',matched:4,value:4,any:[['batch','=','A'],['batch','=','B']]}}]})
 assert(measured.startsWith(normal))
 for(const item of ['group_by(batch)','原始数据','100 × A ÷ B = 50','[x] &gt; [y]','匹配记录数 2','匹配记录数 4',' 或 '])
  assert(measured.includes(item),item)
 await approvals()
 console.log('PASS Windows table evidence, literal Python, review isolation, legacy replies and single-use decisions')
}
module.exports=run
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1})
