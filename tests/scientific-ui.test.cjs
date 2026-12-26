const test=require('node:test'),assert=require('node:assert/strict');
const {build}=require('../app/agent/prompt-skills.cjs');
const skill=require('../app/figures/scientific-skill.cjs');
const defaults=require('../resources/config-contract.json').default;
test('scientific analysis prompts preserve source fields, method limits and measured quantities',()=>{
 const cfg={...defaults,plot_type:'line',analysis:{scientific:null}};
 const system=build('对 EIS 做等效电路拟合',cfg,{kind:'table',fields:['frequency_Hz','Zreal_Ohm','Zimag_Ohm']},[],'test',null).messages[0].content;
 for(const value of ['R0-p(R1,C1)','No mass, geometry, scan rate or sign may be invented','No auto frequency cropping','no Lin-KK/DRT','Raw time traces alone are not sufficient'])assert(system.includes(value),value);
 assert.equal(skill.needed('将文字改为 10 pt',{analysis:{scientific:{operation:'eis_fit'}}}),true);
 assert.equal(skill.needed('将文字改为 10 pt',{}),false);
});
test('GITT length must be supplied as effective geometry, never inferred from unrelated numbers',()=>{
 const patch={analysis:{scientific:{length_cm:.0001,length_source:'user'}}};
 assert.throws(()=>skill.validateRequest(patch,'脉冲持续0.0001秒，请分析GITT'),/有效长度/);
 assert.throws(()=>skill.validateRequest(patch,'有效长度为0.001 cm'),/有效长度/);
 assert.doesNotThrow(()=>skill.validateRequest(patch,'有效长度为 0.0001 cm，来自已核查的 nVm/S。'));
});
test('GITT assumption acknowledgment rejects missing, negated or uncertain confirmation',()=>{
 const patch={analysis:{scientific:{gitt_assumptions_confirmed:true}}};
 for(const text of ['请直接分析GITT','确认短时半无限扩散','我不能确认短时半无限扩散、充分静置与 IR 修正条件。','I do not confirm short-time semi-infinite conditions, relaxation or IR correction.'])assert.throws(()=>skill.validateRequest(patch,text),/确认|confirm|GITT/i,text);
 assert.doesNotThrow(()=>skill.validateRequest(patch,'确认满足短时半无限扩散、充分静置与 IR 修正条件。'));
});
