'use strict';
const {randomUUID}=require('node:crypto');
const c=require('./contract.cjs');

// Compare executable nodes and typed bindings, not titles. UIs, licenses,
// models, preferences and explicitly requested versions remain distinct.
function fingerprint(w){
 return c.digest([w.task,w.inputs,w.nodes.map(({title,...node})=>node),w.outputs,w.resultCard||null,w.license||null]);
}
const select=(object,keys)=>Object.fromEntries(Object.entries(object).filter(([key])=>keys.has(key)));
function derive(w,title){
 return {format:w.format,id:'local/derived-'+randomUUID(),version:'1.0.0',parent:c.refOf(w),
  title:title.slice(0,50),description:w.description,task:w.task,...(w.license?{license:w.license}:{})};
}
function split(w,port){
 c.requireThat(Object.hasOwn(w.outputs,port)&&Object.keys(w.outputs).length>1,'请指定多输出工具的一个有效端口。');
 const nodes=new Map(w.nodes.map(node=>[node.id,node])),keep=new Set(),inputs=new Set();
 function visit({from}){
  if(!from)return;
  const [node,key]=from.split('.');
  if(node==='inputs'){inputs.add(key);return;}
  if(keep.has(node))return;
  keep.add(node);
  for(const binding of Object.values(nodes.get(node).bind))visit(binding);
 }
 visit(w.outputs[port].bind);
 c.requireThat(keep.size,'该输出没有独立计算步骤。');
 return {...derive(w,w.title+' · '+port),inputs:select(w.inputs,inputs),nodes:w.nodes.filter(n=>keep.has(n.id)),
  outputs:{[port]:w.outputs[port]},examples:(w.examples||[]).map(item=>({...item,
   inputs:select(item.inputs,inputs),checks:item.checks.filter(x=>x.port===port)}))};
}

// Specialize only an unambiguous, explicitly requested output. A smaller
// label for the same computation is not worth creating a new workflow.
function specialization(workflow,instruction){
 const match=instruction.match(/(?:只|仅)(?:需|要|保留|输出|提取|计算|返回)(?:输出|提取|计算|返回)?\s*([a-z][a-z0-9_]{0,39})[。！!.\s]*$/u);
 if(!match||Object.keys(workflow.outputs).length<2||!Object.hasOwn(workflow.outputs,match[1]))return;
 const port=match[1];
 if(!workflow.examples?.length||!workflow.examples.every(e=>e.checks.some(c=>c.port===port)))return;
 const w=split(workflow,port);
 if(w.nodes.length<workflow.nodes.length)return w;
}

function fuse(a,b,resolve){
 c.requireThat(c.digest(a.inputs)===c.digest(b.inputs),'输入端口或单位不同。请先在聊天中运行对应步骤，再从实际结果建立方法。');
 c.requireThat(a.license===b.license,'工具许可不同，已保留独立版本。');
 const nodes=[],seen=new Map(),outputs={},aliases=[];
 for(const w of [a,b]){
  const ids=new Map([['inputs','inputs']]),ports={};
  const remap=binding=>{
   if(!binding.from)return binding;
   const [from,port]=binding.from.split('.');
   return {from:ids.get(from)+'.'+port};
  };
  for(const {node} of c.graph(w,resolve).order){
   const {id,title,bind,...rest}=node;
   const resolved=Object.fromEntries(Object.entries(bind).map(([k,x])=>[k,remap(x)]));
   const digest=c.digest([rest,resolved]);
   if(!seen.has(digest)){
    const key='op'+(nodes.length+1);
    seen.set(digest,key);
    nodes.push({...rest,id:key,title,bind:resolved});
   }
   ids.set(id,seen.get(digest));
  }
  for(const [key,value] of Object.entries(w.outputs)){
   const output={...value,bind:remap(value.bind)};
   let name=key;
   if(outputs[name]&&c.digest(output)!==c.digest(outputs[name])){
    for(let n=2;outputs[name];n++)name=key.slice(0,34)+'_'+n;
   }
   ports[key]=name;outputs[name]=output;
  }
  aliases.push(ports);
 }
 const examples=[];
 for(const sample of a.examples||[]){
  const other=b.examples?.find(x=>c.digest(x.inputs)===c.digest(sample.inputs));
  if(!other)continue;
  const checks=[sample,other].flatMap((x,i)=>x.checks.map(check=>({...check,port:aliases[i][check.port]})));
  examples.push({...sample,checks:[...new Map(checks.map(x=>[c.digest(x),x])).values()]});
 }
 c.requireThat(examples.length,'两项工具缺少共同验收样例，没有自动合并。');
 return {...derive(a,a.title+' + '+b.title),description:('组合来源 '+[a,b].map(w=>w.id+'@'+w.version+' '+c.refOf(w).digest).join(' / ')).slice(0,800),
  inputs:a.inputs,outputs,nodes,examples};
}
function request(text){
 const value=text.trim().replace(/^(?:请|帮我|请帮我)/u,'').replace(/[。！!]$/u,'');
 const pair=value.match(/^(?:合并|融合)(?:工具)?[「《“]([^」》”]+)[」》”]\s*(?:和|与|、|\+)\s*(?:工具)?[「《“]([^」》”]+)[」》”]$/u);
 if(pair)return {names:pair.slice(1)};
 const part=value.match(/^(?:拆分|拆出|只保留)(?:工具)?[「《“]([^」》”]+)[」》”][，, ]*(?:(?:的|只保留|只要|输出|保留|端口)\s*)*([a-zA-Z][\w-]*)$/u);
 if(part)return {names:[part[1]],port:part[2]};
}
async function reorganize(library,args,signal){
 const sources=args.names.map(name=>{
  const matches=library.installedAgents().filter(({agent})=>[agent.id,agent.title].includes(name));
  c.requireThat(matches.length===1,'请指定唯一的已安装工具名或标识。');
  return library.resolve(matches[0].agent.workflow);
 });
 const workflow=args.port?split(sources[0],args.port):fuse(...sources,library.resolve);
 const test=await library.testWorkflow(workflow,signal);
 signal?.throwIfAborted();
 c.requireThat(test.successRate===1,'组合后的样例未全部通过，原版保持不变。');
 return library.saveDraft({workflow});
}
module.exports={fingerprint,split,specialization,fuse,request,reorganize};
