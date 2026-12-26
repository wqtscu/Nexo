'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {program,namedLevels,checkLevels}=require('../../app/analysis/table-solver.cjs');
test('accepts a function wrapper and the pre-installed aliases only',()=>{
 const source=program('import pandas as pd\ndef answer(df):\n    return df.x.mean()');
 assert.match(source,/def compute\(df\):\n    return df.x.mean\(\)/);
 for(const s of ['import os','open("x")','df.to_pickle("x")','__import__("os")'])assert.throws(()=>program(s));
});
test('named categorical filters cannot be silently dropped or supplied by a comment',()=>{
 const profile={columns:{survey:{sample:['GROUP1','GROUP10','OTHER'],distinct:3,dtype:'str'}}};
 const levels=namedLevels('2016 年 GROUP1 小学数据',profile);
 assert.deepEqual(levels,[{field:'survey',value:'GROUP1'}]);
 assert.throws(()=>checkLevels('return df.x.mean() # survey GROUP1',levels));
 assert.throws(()=>checkLevels('return df[df.survey=="OTHER"].x.mean()',levels));
 assert.throws(()=>checkLevels('return df[df.survey=="GROUP10"].x.mean()',levels));
 checkLevels('return df[df.survey=="GROUP1"].x.mean()',levels);
 assert.deepEqual(namedLevels('GROUP100',profile),[]);
});

test('distinguishes a proportion from a probability column or continuous percent measurement',()=>{
 const {needsDenominator}=require('../../app/analysis/table-solver.cjs');
 assert.equal(needsDenominator('筛选拟合概率大于 0.5 的行，剩余多少条？'),false);
 assert.equal(needsDenominator('两组湿度中位数高多少个百分点？'),false);
 assert.equal(needsDenominator('这类事件出现时，下一次同类事件的比例是多少？'),true);
});

test('compact profiles are lossless and do not promote data to trusted instructions',()=>{
 const {tableRequest}=require('../../app/analysis/table-solver.cjs')
 const columns=Object.fromEntries([['__proto__',{dtype:'str',missing:1,distinct:2,sample:['PISA','TIMSS']}],
  ['d, 符号',{dtype:'float64',missing:0,distinct:3,sample:[-1.25,0,2.51]}]])
 const profile={rows:3,columns},dictionary='Public dataset conventions'
 const first=tableRequest({question:'PISA 的比例是多少？',unit:'%',profile,dictionary})
 const second=tableRequest({question:'TIMSS 平均值',unit:'分',profile,dictionary})
 assert.equal(first.messages[0].content,second.messages[0].content)
 assert.ok(!first.messages[0].content.includes('PISA'))
 assert.equal(first.messages[1].content.split(',"question"')[0],second.messages[1].content.split(',"question"')[0])
 const sent=JSON.parse(first.messages[1].content)
 assert.equal(sent.dictionary,dictionary)
 assert.deepEqual(sent.namedLevels,[{field:'__proto__',value:'PISA'}])
 assert.equal(sent.profile.rows,3)
 assert.deepEqual(sent.profile.fields,['name','dtype','missing','distinct','sample'])
 assert.deepEqual(Object.fromEntries(sent.profile.columns.map(([name,dtype,missing,distinct,sample])=>[name,{dtype,missing,distinct,sample}])),columns)
 assert.ok(first.needBase&&sent.checks.some(x=>x.includes('denominator')))
 assert.ok(!second.needBase&&!second.messages[1].content.includes('PISA 的比例'))
})
test('calculation directions stay explicit without treating every occurrence of 比 or 同时 as a comparison',()=>{
 const {tableRequest}=require('../../app/analysis/table-solver.cjs')
 const check=question=>JSON.parse(tableRequest({question,profile:{rows:1,columns:{}}}).messages[1].content).checks||[]
 assert.equal(check('同时满足强度和流动性阈值的配合比有多少个？').length,0)
 assert.ok(check('A 比 B 少多少？').some(x=>x.includes('B−A')))
 assert.ok(check('如果 A 和 B 同时优化，帕累托前沿有多少个？').some(x=>x.includes('更优者')))
})
