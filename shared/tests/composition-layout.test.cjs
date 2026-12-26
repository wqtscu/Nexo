const {test}=require('node:test'),assert=require('node:assert/strict'),{normalizeLayout,framesFor,parsePolish,polishBody}=require('../../app/figures/composition-layout.cjs');
const reply=value=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
test('free frames retain asymmetric manual geometry and reject clipped or missing panels',()=>{
 const frames=[{x_mm:5,y_mm:4,width_mm:110,height_mm:60},{x_mm:120,y_mm:70,width_mm:55,height_mm:55}];
 assert.deepEqual(normalizeLayout({height_mm:145,frames},2).frames,frames);
 for(const bad of [[frames[0]],frames.map(f=>({...f,x_mm:300})),frames.map(f=>({...f,width_mm:NaN})),frames.map(f=>({...f,height_mm:10})),frames.map(f=>({...f,path:'/tmp/no'}))])assert.throws(()=>normalizeLayout({height_mm:145,frames:bad},2));
 assert.throws(()=>normalizeLayout({labels:'false'},2));assert.throws(()=>normalizeLayout({columns:1.4},2));
 assert.equal(framesFor({columns:2},4).length,4);assert(!normalizeLayout({frames:null},2).frames);
});
test('AI layout parsing cannot replace sources, execute code or drop panels',()=>{
 const current=normalizeLayout({},2);const frames=framesFor(current,2);
 assert.deepEqual(parsePolish(reply({layout:{frames},panel_labels:['a','b'],message:'Aligned'}),current,2).layout.frames,frames);
 assert(!parsePolish(reply({layout:{columns:1,height_mm:200}}),{...current,frames},2).layout.frames);
 for(const value of [{layout:{frames:frames.slice(0,1)}},{layout:{frames},panels:[]},{layout:{command:'run'}},{layout:{frames},panel_labels:['a']},{layout:{frames},panel_labels:['x\ny','b']}])assert.throws(()=>parsePolish(reply(value),current,2));
 const body=polishBody('deepseek-flash','align',current,[{title:'Curve',path:'/private/raw.csv'},{title:'Image',raw:[1,2]}],'en');
 assert(!JSON.stringify(body).includes('/private'));assert(!JSON.stringify(body).includes('raw.csv'));assert(body.max_tokens<=1800);
});
