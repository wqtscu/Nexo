const {test}=require('node:test'),assert=require('node:assert/strict');
const f=require('../app/figures/figures.cjs'),defaults=require('../resources/config-contract.json').default;
const artifact=(n,type='rate')=>({id:'a'+n,config:{...structuredClone(defaults),plot_type:type},datasetId:'data',out:'/fake/'+n,createdAt:n});
test('Legacy history separates chart types, retains the selected revision and at most three versions per figure',()=>{
 const versions=[artifact(1),artifact(2),artifact(3),artifact(4),artifact(5,'gcd')];const s={versions,artifact:versions[0],config:versions[0].config,template:'nature_2025'};
 const removed=f.ensure(s);assert.equal(s.figures.length,2);assert.equal(s.artifact.id,'a1');assert.equal(s.versions.length,3);assert.equal(removed.length,1);assert.deepEqual(f.ensure(s),[]);
});
test('Selecting old version then editing branches from it and keeps three latest generated versions with stable numbers',()=>{
 const s={versions:[],artifact:null,config:structuredClone(defaults),template:'nature_2025'};f.ensure(s);
 for(let n=1;n<=4;n++)f.commit(s,artifact(n));assert.deepEqual(s.versions.map(a=>a.versionNumber),[2,3,4]);
 s.artifact=s.versions[0];s.config=s.artifact.config;f.sync(s);const removed=f.commit(s,artifact(5));assert.equal(removed[0].id,'a2');assert.deepEqual(s.versions.map(a=>a.versionNumber),[3,4,5]);
});
test('New figure inherits template without old axes or annotations; switching restores independent config',()=>{
 const s={versions:[],artifact:null,config:structuredClone(defaults),template:'nature_2025',datasetId:'data'};f.ensure(s);const first=s.activeFigureId;s.config.style.ylim=[3000,6000];s.config.style.point_highlights=[{series:'*',point_indices:[3]}];
 f.create(s);assert.equal(s.datasetId,'data');assert.equal(s.config.style.ylim,null);assert.deepEqual(s.config.style.point_highlights,[]);assert.equal(s.template,'nature_2025');f.select(s,first);assert.deepEqual(s.config.style.ylim,[3000,6000]);assert.throws(()=>f.select(s,'missing'),/不存在/);
});
