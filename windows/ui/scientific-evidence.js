import {t} from './locale.js'
import {replyHTML,codeBlock} from './reply.js'

const list=value=>Array.isArray(value)?value:[]
const fields=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{}
const text=value=>typeof value==='string'?value:''
const number=value=>Number.isFinite(value)?String(value):'—'
const literal=value=>typeof value==='string'?value:number(value)
const column=name=>'['+text(name).replaceAll(']',']]')+']'
const series=items=>list(items).map(literal).join(', ')
const lines=items=>items.filter(Boolean).join('\n')

// The attachment, model and program are content only. Never interpret a receipt
// as Markdown, a link, or a new request to run code.
function scalarLines(receipt){
 const values=fields(receipt.scalars),aliases=new Map()
 for(const [name,key] of Object.entries(fields(receipt.bindings))){
  if(typeof key!=='string'||!key)continue
  if(!aliases.has(key))aliases.set(key,[])
  aliases.get(key).push(name)
 }
 const keys=new Set([...Object.keys(values),...aliases.keys()])
 return [...keys].sort().map(key=>{
  const names=aliases.get(key)?.sort()
  const label=names&&(names.length>1||names[0]!==key)?names.join(', ')+' → '+key:key
  return label+' = '+number(values[key])
 }).join('\n')
}

function filters(where,any){
 const condition=rule=>{
  const [name,op,target]=list(rule)
  if(op==='missing'||op==='present')return column(name)+' '+t(op==='missing'?'缺失':'非空')
  const right=typeof target==='string'?JSON.stringify(target):target?.column?column(target.column):number(target)
  return column(name)+' '+text(op)+' '+right
 }
 const all=list(where).map(condition),alternatives=list(any).map(condition)
 if(alternatives.length)all.push('('+alternatives.join(' '+t('或')+' ')+')')
 return all.join(' '+t('且')+' ')
}

// Declarative measures store the filters and counts for each operand separately.
function measurement(metric,value,grouped){
 const {op,by,where,any,matched,valid,record,ties,tie,rank,p}=metric
 const names=metric.column?[metric.column]:list(metric.columns)
 const position=grouped?'分组序号（按首次出现排序）':'数据序号'
 const formula=text(op)+'('+names.map(column).join(', ')+')'+(by?' → '+(by==='$record'?t(position):column(by)):'')
 const counts=[['匹配记录数',matched],['有效记录',valid],[position,record],['极值记录数',ties]]
 return lines([formula+' = '+number(value),filters(where,any),
  counts.filter(([,n])=>Number.isSafeInteger(n)).map(([name,n])=>t(name)+' '+n).join(' · '),
  Number.isFinite(p)&&Number.isSafeInteger(rank)&&'k = ⌈'+p+' × '+number(valid)+'⌉ = '+rank,
  tie&&t('并列时取最小值')+' '+column(tie),(tie||ties>1)&&t('同值时取文件中首条')])
}
function measures(receipt,section){
 const operations=new Map([['difference','A − B'],['ratio','A ÷ B'],['percent','100 × A ÷ B'],
  ['per_mille','1000 × A ÷ B'],['percent_change','100 × (A − B) ÷ B']])
 return section(t('方法'),lines(list(receipt.steps).map(text)))+receipt.metrics.map(metric=>{
  const key=text(metric?.key)
  if(!key)return ''
  const value=receipt.values?.[key],raw=receipt.grouped&&metric.source==='rows'
  const grouped=receipt.grouped&&!raw,formula=operations.get(metric.op)
  const description=formula?lines([formula+' = '+number(value),...['left','right'].map((side,i)=>{
   const term=fields(metric[side])
   return (i?'B':'A')+' · '+measurement(term,term.value,grouped)
  })]):measurement(metric,value,grouped)
  return section(key+(raw?' · '+t('原始数据'):''),description)
 }).join('')
}

const methods=new Map([['stratified','分组与分层'],['holdout','留出验证'],['paired','配对条件'],['coincidence','同步条件']])
function scientific(receipt,section){
 const {method,plan={},audit={}}=receipt
 const group=method==='paired'?{column:plan.condition,values:plan.values}:plan.group
 const parts=[column(plan.y)]
 if(group){
  const [a,b]=list(group.values),strict=group.high==='gt'
  const labels=b!==undefined?'A = '+literal(a)+' · B = '+literal(b):
   'A '+(strict?'≤ ':'< ')+number(group.threshold)+' · B '+(strict?'> ':'≥ ')+number(group.threshold)
  parts.push(column(group.column)+' · '+labels)
 }
 if(method==='stratified'){
  for(const level of list(plan.strata))parts.push(column(level?.column)+(level?.bins?' · [a, b) · '+series(level.bins):''))
  parts.push('B − A · '+t('总体')+' '+number(receipt.overall?.difference)+' · '+t('共同层等权')+' '+
   (receipt.sharedStrata===0?t('无共同层'):number(receipt.equalWeightDifference)))
  for(const row of list(receipt.strata))parts.push(series(row?.key)+' · n (A / B) '+number(row?.aN)+' / '+number(row?.bN)+
   ' · B − A = '+number(row?.difference)+' · SE '+number(row?.se)+' · '+t('首行')+' '+number(row?.aLine)+' / '+number(row?.bLine))
  if(receipt.omittedStrata>0)parts.push(t('未展开的层数')+' '+number(receipt.omittedStrata))
 }else if(method==='holdout'){
  const split=fields(receipt.split),estimator=fields(receipt.estimator),rule=fields(plan.split)
  parts.push('x = '+column(plan.x)+' · ŷ = β₀ + β₁x · β₀ = '+number(estimator.intercept)+' · β₁ = '+number(estimator.slope))
  if(rule.mode==='time')parts.push(t('验证集')+' · '+column(rule.column)+' ≥ '+literal(split.cutoff??rule.cutoff))
  if(rule.mode==='group')parts.push(t('验证集')+' · '+column(rule.column)+' ∈ {'+series(rule.heldOut)+'}')
  if(rule.mode==='row')parts.push(t('按筛选后文件顺序切分')+' · '+t('训练集')+' 1 … '+number(split.trainThroughRow))
  for(const [title,sample] of [['训练集',receipt.train],['验证集',receipt.validation],['训练均值基线',receipt.baseline]]){
   parts.push(t(title)+' · RMSE '+number(sample?.rmse)+' · MAE '+number(sample?.mae)+' · R² '+number(sample?.r2))
  }
 }else if(method==='paired'){
  parts.push(column(plan.unit)+' × '+column(plan.period),'B − A · '+t('每对等权')+' '+number(receipt.difference)+
   ' · '+t('每个单元等权')+' '+number(receipt.equalUnitDifference))
  for(const pair of list(receipt.proof))parts.push(t('原始行号')+' (A / B) '+number(pair?.aLine)+' / '+number(pair?.bLine)+' · B − A = '+number(pair?.difference))
 }else{
  parts[0]+=(plan.high==='gt'?' > ':' ≥ ')+number(plan.threshold)
  parts.push(column(plan.period)+' × '+column(plan.occasion)+' · '+t('不同单元数')+' '+column(plan.unit)+' ≥ '+number(plan.minimumUnits),
   t('出现高值')+' '+number(receipt.highOccasions)+' · '+t('达到同步阈值')+' '+number(receipt.sharedOccasions))
  for(const event of list(receipt.proof))parts.push(t('原始行号')+' '+series(event?.lines)+' · '+t('高值单元数')+' '+number(event?.highUnits))
 }
 const operators=new Map([['eq','='],['ne','≠'],['gt','>'],['gte','≥'],['lt','<'],['lte','≤']])
 const where=list(plan.filters).map(rule=>[rule?.column,operators.get(rule?.op),rule?.value])
 return section(t(methods.get(method)),lines(parts))+section(t('数据范围'),lines([
  filters(where),t('匹配记录数')+' '+number(audit.selectedRows)+' · '+t('有效记录')+' '+number(audit.usedRows)+
   ' · '+t('筛除行数')+' '+number(audit.filteredRows)+' · '+t('缺失')+' '+number(audit.missingRows),
  audit.otherGroupRows>0&&t('其他组')+' '+number(audit.otherGroupRows),
  audit.missingFilterRows>0&&t('筛选字段缺失')+' '+number(audit.missingFilterRows),
  plan.unit&&column(plan.unit)+' · n = '+number(audit.unitCount)+' · '+t('同一单元的重复行')+' '+number(audit.repeatedUnitRows)
 ]))+section(t('计算假设'),lines(list(receipt.limitations).map(text)))
}

// Retries do not imply replication. Only label a comparison if the receipt
// identifies two different programs. Keep rejected values and code private.
function comparisonLabel(receipt){
 const check=fields(receipt.crossCheck),programs=list(check.programs)
 if(!Number.isSafeInteger(receipt.attempts)||receipt.attempts<2||programs.length!==2||
  !programs.every(x=>/^[0-9a-f]{64}$/.test(text(x)))||programs[0]===programs[1])return ''
 if(check.outcome==='recomputed'&&receipt.attempts>=3)return t('已重新计算')
 if(![1,2].includes(check.selected)||!Array.isArray(check.different))return ''
 if(check.outcome==='resolved'&&check.different.length&&text(check.resolution).trim())return t('已处理计算分歧')
 if(check.outcome==='reviewed'&&!check.different.length&&list(check.same).length)return t('已比对两份计算')
 return ''
}

function evidence(receipt,esc){
 const isolated=receipt.method==='isolated',fixed=methods.has(receipt.method)
 if(fixed&&(!receipt.plan||!receipt.audit))return ''
 if(!fixed&&!isolated&&!list(receipt.metrics).length)return ''
 const rows=fixed?receipt.audit.rows:receipt.rows
 const title=t('计算依据')+(Number.isSafeInteger(rows)&&rows>=0?' · '+t('%ld 行').replace('%ld',String(rows)):'')
 const section=(name,content)=>content?'<p><strong>'+esc(name)+'</strong><br>'+esc(content)+'</p>':''
 const fold=(name,html)=>'<details><summary>'+esc(name)+'</summary>'+html+'</details>'
 const file=text(receipt.filename).split(/[\\/]/).pop()
 const meta=[text(receipt.model)&&t('模型')+' '+receipt.model,Number.isSafeInteger(receipt.attempts)&&
  receipt.attempts>0&&t('尝试次数')+' '+receipt.attempts,isolated&&comparisonLabel(receipt)].filter(Boolean).join(' · ')
 let body=section(t('输入'),file)+(meta?'<p class="meta">'+esc(meta)+'</p>':'')
 if(fixed)body+=scientific(receipt,section)
 else if(isolated)body+=section(t('方法'),text(receipt.steps))
 else body+=measures(receipt,section)
 if(fixed||isolated){
  const label=(Object.keys(fields(receipt.bindings)).length?t('字段')+' → ':'')+t('指标')
  const metrics=scalarLines(receipt)
  if(metrics)body+=fixed?fold(label,'<p>'+esc(metrics)+'</p>'):section(label,metrics)
 }
 // Only the accepted review and selected function body belong to this result.
 if(isolated&&text(receipt.review).trim())body+=fold(t('模型复核意见'),'<p>'+esc(receipt.review)+'</p>')
 if(isolated&&text(receipt.code).trim())body+=fold('Python · '+t('代码'),codeBlock('Python',receipt.code,esc))
 if(/^[0-9a-f]{64}$/i.test(text(receipt.sha256)))body+='<p class="meta">SHA-256 '+esc(receipt.sha256)+'</p>'
 return '<details class="calcDetails"><summary>'+esc(title)+'</summary><div class="calcBody calcEvidence rp-body">'+body+'</div></details>'
}

export function renderReply(m,esc){
 const receipt=m.tableCalculation,markdown=value=>replyHTML(value,esc)
 if(!receipt||m.error)return markdown(m.text)
 // Attachment replies may contain any number of paragraphs or a single JSON object.
 if(receipt.method||receipt.metrics||receipt.attachmentId)return markdown(m.text)+evidence(receipt,esc)
 // Earlier /计算 messages embed the method, source and input hash in the text.
 const parts=String(m.text||'').split('\n\n')
 if(parts.length<4)return markdown(m.text)
 const headline=parts.shift(),method=parts.shift(),u=receipt.usage
 const measured=u&&[u.prompt_tokens,u.completion_tokens,u.total_tokens].every(n=>Number.isSafeInteger(n)&&n>=0)
 const cost=measured?'<p class="meta">模型报告用量（含重试） · 输入 '+u.prompt_tokens+' · 输出 '+u.completion_tokens+' · 合计 '+u.total_tokens+' tokens</p>':''
 return '<strong class="calcSummary">'+esc(headline)+'</strong>'+markdown(method)+
  '<details class="calcDetails"><summary>计算代码与数据来源</summary><div class="calcBody">'+cost+markdown(parts.join('\n\n'))+'</div></details>'
}
