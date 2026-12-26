const {test}=require('node:test'),assert=require('node:assert/strict');
const {build}=require('../app/agent/prompt-skills.cjs');
const defaults=require('../resources/config-contract.json').default;
const context={kind:'table',fields:['body_mass_g','species'],current_series:[{key:'Adelie'}],available_datasets:[{id:'penguins',kind:'table',fields:['body_mass_g','species']}]};
test('New chart and variable changes retain data schema even when they mention appearance',()=>{
 for(const instruction of ['新建雨云图，颜色用蓝色','把体重转为累积曲线','change to ECDF line','创建森林图并标均值','按物种分组，颜色蓝色','横轴用鳍肢长度，纵轴用体重','x 轴设为 bill_length_mm']){
  const b=build(instruction,{...defaults,plot_type:'scatter'},context,[],'deepseek-flash');
  assert.match(b.messages[0].content,/General scientific plotting/,instruction);
  const c=JSON.parse(b.messages[1].content).dataset_context;assert.deepEqual(c.fields,context.fields,instruction);assert.deepEqual(c.available_datasets[0].fields,context.fields,instruction);
 }
});
test('Pure appearance remains compact and continuation retains the earlier planning context',()=>{
 const edit=build('纵轴从零开始',{...defaults,plot_type:'scatter'},context,[],'deepseek-flash');assert.equal(JSON.parse(edit.messages[1].content).dataset_context.fields,undefined);assert(!edit.messages[0].content.includes('General scientific plotting'));
 const again=build('继续上次的蓝色曲线',{...defaults,plot_type:'scatter'},context,['新建雨云图，颜色蓝色'],'deepseek-flash');assert.match(again.messages[0].content,/General scientific plotting/);assert.deepEqual(JSON.parse(again.messages[1].content).dataset_context.fields,context.fields);
});
