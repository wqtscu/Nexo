const {test}=require('node:test'),assert=require('node:assert/strict');
const {payload,requestPatch,setUsageReporter}=require('../app/models/services.cjs');const {route,compactContext}=require('../app/agent/prompt-skills.cjs');
const defaults=require('../resources/config-contract.json').default;const usage=require('../app/models/usage.cjs');const f=require('../app/figures/figures.cjs');
test('Observed misplaced presentation envelope is corrected without guessing coordinates or calling another model',()=>{
 const {parsePatch}=require('../app/models/services.cjs');const highlight=[{series:'real-cell',point_indices:[3],color:'#ff0000',label:'异常'}];const r=x=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(x)}}]});
 assert.deepEqual(parsePatch(r({plot_type:'rate',point_highlights:highlight})),{plot_type:'rate',style:{point_highlights:highlight}});
 assert.throws(()=>parsePatch(r({style:{point_highlights:[]},point_highlights:highlight})),/重复/);
 assert.throws(()=>parsePatch(r({active_mass_g:1,point_highlights:highlight})),/不允许/);
});
test('Compact cloud context keeps verified facts and real series selectors while removing paths and raw samples',()=>{
 const ctx=compactContext({path:'/private/data.csv',raw_rows:[{voltage:3.45678}],has_verified_mass:false,has_rate_definition:true,reviewed_rate_cycles:[2,4],current_series:[{key:'actual',points:4,source_dataset_id:'one',derived_id:null,path:'/private'}],available_datasets:[{id:'one',title:'input',capabilities:['rate'],has_verified_mass:false,has_rate_definition:true,path:'/private'}]});
 assert.equal(ctx.has_verified_mass,false);assert.equal(ctx.has_rate_definition,true);assert.deepEqual(ctx.reviewed_rate_cycles,[2,4]);assert.equal(ctx.current_series[0].key,'actual');assert.equal(ctx.available_datasets[0].capabilities[0],'rate');assert(!JSON.stringify(ctx).includes('/private'));assert(!JSON.stringify(ctx).includes('3.45678'));
});
test('Nondefault axes, highlights and transforms survive context compression; history and output are bounded',()=>{
 const c=structuredClone(defaults);c.style.ylim=[3000,null];c.style.point_highlights=[{series:'real',point_indices:[3]}];c.derived_series=[{id:'scaled',y_scale:1.2}];const b=payload('轴上限自动',c,{},['old','recent1','recent2'],'deepseek-flash');const sent=JSON.parse(b.messages[1].content);
 assert.deepEqual(sent.current_config.style.ylim,[3000,null]);assert.equal(sent.current_config.style.point_highlights[0].series,'real');assert.equal(sent.current_config.derived_series[0].y_scale,1.2);assert.deepEqual(sent.recent_plot_requests,['recent1','recent2']);assert(b.max_tokens<4096);
});
test('Star, labels and anomaly request gets all required schemas; unfamiliar instructions fall back to complete rules',()=>{
 const p=payload('图例五角星，每个数据点标出数值，第三点红圈标异常',defaults,{},[],'deepseek-flash');assert.match(p.messages[0].content,/legend_styles/);assert.match(p.messages[0].content,/ONE-BASED/);assert.match(p.messages[0].content,/point_labels/);assert.deepEqual(route('帮我精修一下'),['axes','curves','annotations','data']);
});
test('Stable core and axis skill prefix are reused across ordinary axis requests',()=>{
 const a=payload('纵轴下限 3000',defaults,{},[],'deepseek-flash'),b=payload('横轴刻度间隔 0.5',defaults,{},[],'deepseek-flash');assert.equal(a.messages[0].content,b.messages[0].content);assert.notEqual(a.messages[1].content,b.messages[1].content);assert.match(a.messages[0].content,/mAh_g needs has_verified_mass OR has_recorded_specific_capacity/);
});
test('Missing provider usage remains unknown and is never claimed as zero; totals include repair requests',async()=>{
 const original=global.fetch,entries=[];let calls=0;setUsageReporter(e=>entries.push(e));global.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:++calls===1?'{"type":"rate"}':'{"plot_type":"rate"}'}}],...(calls===2?{usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110,prompt_cache_hit_tokens:64,prompt_cache_miss_tokens:36}}:{})})});
 try{await requestPatch('isolated-test-key','deepseek-flash',{messages:[]});assert.equal(entries.length,2);assert.equal(entries[0].total,null);let u={};for(const e of entries)u=usage.add(u,e);assert.equal(u.requests,2);assert.equal(u.reported,1);assert.equal(u.total,110);assert.equal(u.cacheHit,64)}finally{global.fetch=original;setUsageReporter(null)}
});
test('Deleting the final figure creates a clean blank; restore retains data and version without overwriting it',()=>{
 const s={config:structuredClone(defaults),template:'nature_2025',datasetId:'input',artifact:null,versions:[]};f.ensure(s);const id=s.activeFigureId;f.rename(s,id,'图一');s.config.style.title='印在图里的标题';const a={id:'v1',config:structuredClone(s.config),out:'/fake/snapshot',createdAt:1};f.commit(s,a);f.remove(s,id);assert.equal(s.figures.length,1);assert.equal(s.artifact,null);assert.equal(s.config.style.title,'');assert.equal(s.datasetId,'input');f.restore(s,id);assert.equal(s.figures.length,1);assert.equal(s.artifact.id,'v1');assert.equal(s.config.style.title,'印在图里的标题');assert.equal(s.figures.at(-1).title,'图一');
});
test('Cycle numbers do not route to annotation skill; explicit continuation retains annotation context',()=>{
 assert(!route('曲线改为第 2 圈').includes('annotations'));
 const p=payload('继续上次的修改',defaults,{},['第三点红圈并标注异常'],'deepseek-flash');assert.match(p.messages[0].content,/ONE-BASED/);
});
test('Presentation-only requests omit large cycle inventory but keep evidence and selectors',()=>{
 const p=payload('纵轴从零开始',defaults,{cycles:Array.from({length:10000},(_,i)=>i),has_verified_mass:false,current_series:[{key:'cell-1',points:10000}],available_datasets:[{id:'one',title:'sample',cycles:[1,2],has_verified_mass:false,capabilities:['cycling']}]},[],'deepseek-flash');const c=JSON.parse(p.messages[1].content).dataset_context;assert.equal(c.cycles,undefined);assert.equal(c.available_datasets[0].cycles,undefined);assert.equal(c.has_verified_mass,false);assert.equal(c.current_series[0].key,'cell-1');
});
test('Shared repair budget prevents a third call, and current display units remain editable',async()=>{
 const {parsePatch}=require('../app/models/services.cjs');assert.deepEqual(parsePatch({choices:[{finish_reason:'stop',message:{content:'{"current_unit":"mA"}'}}]}),{current_unit:'mA'});
 const original=global.fetch;let calls=0;global.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:++calls===1?'bad':'{"style":{"title":"ok"}}'}}]})});try{const budget={remaining:1};await requestPatch('fake','deepseek-flash',{messages:[]},undefined,budget);assert.equal(calls,2);assert.equal(budget.remaining,0);global.fetch=async()=>{calls++;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'bad'}}]})}};await assert.rejects(requestPatch('fake','deepseek-flash',{messages:[]},undefined,budget));assert.equal(calls,3)}finally{global.fetch=original}
});
