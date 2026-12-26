const test=require('node:test'),assert=require('node:assert/strict');
const skills=require('../app/agent/prompt-skills.cjs'),{parsePatch}=require('../app/models/services.cjs'),contract=require('../resources/config-contract.json');
test('Scientific field mapping and fixed statistical methods survive the model contract',()=>{
 const value={plot_type:'scatter',mapping:{x:'Time (s)',y:['Signal (mV)'],group:'Sample'},analysis:{fit:'linear'},filters:[{column:'Time (s)',op:'gte',value:0}]};
 assert.deepEqual(parsePatch({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]}),value);
 assert.throws(()=>parsePatch({choices:[{finish_reason:'stop',message:{content:JSON.stringify({...value,python:'exec()'})}}]}),/不允许的字段/);
});
test('Research planning has deterministic statistics schemas and no raw rows',()=>{
 const context={kind:'table',fields:['Time (s)','Signal (mV)'],rows:[{private_value:123456.789}],current_analysis:[{method:'unweighted ordinary least squares',n:8,slope:2,r_squared:.98}]};
 const request=skills.build('画散点并进行线性拟合',{...contract.default,plot_type:'scatter'},context,[],'deepseek-flash',null);
 assert.match(request.messages[0].content,/Scott bandwidth/);assert.match(request.messages[0].content,/color_range/);assert.match(request.messages[1].content,/r_squared/);assert(!JSON.stringify(request).includes('123456.789'));
});
test('Appearance edits omit unused statistical instructions while preserving all relevant styles',()=>{
 const config={...contract.default,plot_type:'scatter'},context={kind:'table',current_series:[{key:'A',points:50}]};
 const small=skills.build('把图例移到右上角',config,context,[],'deepseek-flash',null,{promptMode:'economy'}),full=skills.build('把图例移到右上角',config,context,[],'deepseek-flash',null,{promptMode:'full'});
 assert.match(small.messages[0].content,/legend_styles/);assert(!small.messages[0].content.includes('Scott bandwidth'));assert(JSON.stringify(small).length<JSON.stringify(full).length*.7);
});

test('Expanded scientific plots preserve fixed methods and supplied uncertainty boundaries',()=>{
 const config={...contract.default,plot_type:'raincloud'},context={kind:'table',fields:['species','mean','sd']};
 const req=skills.build('用这些真实测量画雨云图，再把均值和 SD 画成横向区间图',config,context,[],'deepseek-flash',null);
 assert.match(req.messages[0].content,/Raincloud=half violin/);assert.match(req.messages[0].content,/never as confidence intervals/);
 assert.match(req.messages[0].content,/lower:column/);assert(contract.plot_types.includes('ecdf'));
 const patch={plot_type:'forest',mapping:{x:'species',y:['mean'],error:'sd',lower:null,upper:null}};
 assert.deepEqual(parsePatch({choices:[{finish_reason:'stop',message:{content:JSON.stringify(patch)}}]}),patch);
});

test('Economy annotation requests retain the active plot coordinate meaning without full statistics or raw rows',()=>{
 const cases={
  forest:[/x is the supplied estimate/,/y is category layout/,/fields:\["x"\]/,/do not relabel SD as CI/],
  ecdf:[/x is the measured value/,/y is cumulative probability/,/sorted unique ECDF knots, not original source rows/],
  strip:[/y is the original measured value/,/layout-only jitter/,/fields:\["y"\]/,/source-row order within each series/],
  raincloud:[/y is the original measured value/,/layout-only jitter/,/fields:\["y"\]/,/raw observations within each series, not KDE samples/]
 };
 const context={kind:'table',columns:[{name:'private_column',numeric:true}],rows:[{value:987654.321}],current_series:[{key:'A',points:20}]};
 for(const [kind,checks] of Object.entries(cases)){
  const config={...contract.default,plot_type:kind};
  for(const instruction of ['标注每个数值','把第三个点圈出来']){
   const req=skills.build(instruction,config,context,[],'deepseek-flash',null,{promptMode:'economy'}),system=req.messages[0].content;
   for(const pattern of checks)assert.match(system,pattern,kind+' '+instruction);
   assert(!system.includes('General scientific plotting'),kind+' should still omit the full research schema');
   assert(!system.includes('Scott bandwidth'),kind+' should still omit unused statistical instructions');
   assert(!req.messages[1].content.includes('private_column'));assert(!JSON.stringify(req).includes('987654.321'));
   const semanticTail=system.slice(system.lastIndexOf('Active '+kind+' figure:'));
   assert(semanticTail.length<300,kind+' coordinate reminder must stay compact');
   for(const other of Object.keys(cases).filter(x=>x!==kind))assert(!system.includes('Active '+other+' figure:'));
  }
 }
});
