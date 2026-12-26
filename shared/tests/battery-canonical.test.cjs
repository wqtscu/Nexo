'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {canonicalBatteryTask,createNativeNext}=require('../../app/agent/native-agent.cjs');
const context={datasets:[{id:'a',kind:'timeseries',capabilities:['gcd']},{id:'b',kind:'timeseries',capabilities:['gcd']},{id:'rest',kind:'timeseries',capabilities:['voltage_time']}]};
const instruction='请每个文件单独绘制前10个已记录循环的充放电曲线，保留三张独立图，再合成带 a、b、c 标识的大图。容量保持 mAh；不要猜质量。只有静置记录的文件请明确说明不适用。';
test('canonical battery task uses actual scoped IDs and only explicit per-file first-N GCD composition',()=>{
 assert.equal(require('../../app/agent/agent-batch.cjs').compactDataset({id:'raw',meta:{kind:'timeseries'},context:{capabilities:['gcd']}}).kind,'timeseries');
 assert.deepEqual(canonicalBatteryTask(instruction,context),{tool:'plot_battery_files',args:{datasetIds:['a','b','rest'],firstCycles:10,capacity_unit:'mAh'}});
 assert.equal(canonicalBatteryTask('逐文件绘制前十圈充放电曲线，再组合成组图。',context).args.firstCycles,10);
 assert.equal(canonicalBatteryTask('For each file draw the first 8 recorded cycles of charge and discharge and combine the panels, capacity Ah.',context).args.capacity_unit,'Ah');
 assert.deepEqual(canonicalBatteryTask(instruction,{datasets:context.datasets.slice(0,1)}).args.datasetIds,['a']);
 for(const text of ['请每个文件单独绘制前10圈充放电曲线合成组图，用 Python 保留代码。','请每个文件单独绘制前10圈充放电平均曲线，再组合。','请每个文件单独绘制前10圈充放电，合成带内嵌图的大图。','不要绘制每个文件单独的前10圈充放电曲线合成图。','修改现有图：每个文件单独前10圈充放电，再合成组图。','每个文件单独前10圈充放电，但无需绘制组合。','每个文件单独绘制前51圈充放电合成组图。','将所选曲线变蓝。','只对a.csv每个文件单独绘制前10圈充放电曲线再合成组图。','每个文件单独绘制前10圈充放电曲线，但不保留独立图，合成组图即可。','对每个文件分析前10圈循环稳定性并组合结果。'])assert.equal(canonicalBatteryTask(text,context),null,text);
 assert.equal(canonicalBatteryTask(instruction,{datasets:[...context.datasets,{id:'other',kind:'table'}]}),null);
 assert.equal(canonicalBatteryTask(instruction,{datasets:context.datasets.slice(2)}),null);
});
test('host seed is an accounted native step; model sees its real observation and no fabricated tool result',async()=>{
 const command=canonicalBatteryTask(instruction,context);let calls=0;
 const next=createNativeNext({initialCommand:command,model:'deepseek-flash',instruction,initialContext:context,reasoning:x=>x,request:async body=>{calls++;const tool=body.messages.find(m=>m.role==='tool');assert(tool);assert.equal(JSON.parse(tool.content).plotted,2);return {choices:[{finish_reason:'stop',message:{content:'两张独立图与组合已完成；静置文件不适用。'}}]};}});
 const first=await next({history:[],remaining:24});assert.deepEqual(first,command);assert.equal(calls,0);
 const final=await next({history:[{command:first,result:{complete:true,plotted:2,excluded:1}}],remaining:23});assert(final.message);assert.equal(calls,1);
});
test('required evidence cannot silently become complete after bounded final repairs',async()=>{
 let calls=0;const next=createNativeNext({model:'deepseek-flash',instruction,initialContext:context,reasoning:x=>x,validateFinal:()=>({message:'组合图缺失',requireComplete:true}),request:async()=>{calls++;return {choices:[{finish_reason:'stop',message:{content:'全部完成'}}]};}});
 await assert.rejects(next({history:[],remaining:24}),error=>error.code==='AGENT_INCOMPLETE'&&/组合图缺失/.test(error.message));assert.equal(calls,3);
});
