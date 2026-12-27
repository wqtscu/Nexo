'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {render} = require('../../app/analysis/scientific-review.cjs');

const root = path.resolve(__dirname, '../..');
const runtime = process.platform === 'win32' ? 'runtime/python/python.exe' : 'runtime/darwin-'+process.arch+'/python/bin/python3';
const python = process.env.VOLTF_PYTHON || (fs.existsSync(path.join(root,runtime)) ? path.join(root,runtime) :
    process.platform === 'win32' ? 'python' : 'python3');
const driver = `
import json,sys
sys.path.insert(0, '.')
from scientific_review import evaluate
params=json.load(sys.stdin)
for plan in params['plans']:
    try:
        result=evaluate(params['file'], params['digest'], plan)
    except ValueError as e:
        result={'error':str(e)}
    print(json.dumps(result,allow_nan=False))
`;

function evaluate(bytes, plans, options={}) {
    const build = path.join(root,'build');
    fs.mkdirSync(build,{recursive:true});
    const folder = fs.mkdtempSync(path.join(build,'scientific-review-'));
    try {
        const file = path.join(folder,'synthetic'+(options.suffix || '.csv'));
        fs.writeFileSync(file,bytes);
        const digest = options.digest ?? createHash('sha256').update(bytes).digest('hex');
        const p = spawnSync(python,['-I','-B','-c',driver],{
            cwd:path.join(root,'backend'),input:JSON.stringify({file,digest,plans}),encoding:'utf8',timeout:60000
        });
        assert.ifError(p.error);
        assert.equal(p.status,0,p.stderr);
        const out = p.stdout.trim().split('\n').map(row=>JSON.parse(row));
        assert.equal(out.length,plans.length);
        for(const result of out) {
            if(options.invalid) assert.ok(result.error,'Unsafe or ambiguous request succeeded');
            else {
                assert.ifError(result.error);
                assert.equal(result.sha256,digest);
                assert(JSON.stringify(result).length<18000);
                const a=result.audit;
                assert.equal(a.rows,a.selectedRows+a.filteredRows);
                assert.equal(a.selectedRows,a.usedRows+a.otherGroupRows+a.missingRows);
            }
        }
        return out;
    } finally {
        fs.rmSync(folder,{recursive:true,force:true});
    }
}

const near = (a,b) => assert.ok(Math.abs(a-b)<1e-10, a+' != '+b);
test('numeric references cannot concatenate digits or exponents in narrative fields',()=>{
 const scalars={a:16,b:5};
 for(const answer of ['{{a-b}}0','{{a-b}}{{b}}','{{a-b}}e4','2{{b}}','1.{{a}}','{{a}}.2','1E-{{b}}']){
  assert.equal(render('',{answer},scalars),undefined);
  assert.equal(render('JSON numeric key x. String key note.',{numbers:{x:'a'},strings:{note:answer}},scalars),undefined);
 }
 assert.equal(render('',{answer:'差 {{a-b}}秒，读数 {{a}}.'},scalars),'差 11秒，读数 16.');
});

test('writer keeps relevant method notes and sends an identical study only once',async()=>{
 const {writeEvidence}=require('../../app/analysis/scientific-review.cjs');
 const markers={stratified:'private strata',paired:'nonPositive',coincidence:'For synchronized events',
  holdout:'training mean exclusively',isolated:'For isolated calculations'};
 for(const method of Object.keys(markers)){
  const question='Return JSON with numeric key x and string fields note, reason.';
  const study={scope:'检查范围',sensitivity:'核对方向'};
  const review=Object.values(study).join('\n\n');
  const evidence={method,scalars:{x:4},...(method==='isolated'?{study,review}:{})};
  let calls=0;
  const result=await writeEvidence(async({messages})=>{
   assert.equal(++calls,1);
   for(const [name,marker] of Object.entries(markers))assert.equal(messages[0].content.includes(marker),method===name);
   const sent=JSON.parse(messages[1].content).evidence;
   assert.equal(sent.review,undefined);
   if(method==='isolated')assert.deepEqual(sent.study,study);
   return {choices:[{message:{content:JSON.stringify({numbers:{x:'x'},strings:{note:'说明',reason:'结果 {{x}}'}})}}]};
  },{question,evidence},new AbortController().signal);
  assert.equal(result.numbers.x,'x');
  if(method==='isolated')assert.equal(evidence.review,review);
 }
});

const contrast = {method:'stratified',y:'y',group:{column:'g',values:['A','B']},strata:[{column:'site'}]};
const fit = {method:'holdout',x:'x',y:'y',split:{mode:'row',trainFraction:0.6}};

test('prose binds one operation on two scalar names, including in JSON text only',()=>{
    const facts={初值:0.1,end_2:0.3,offset:-2};
    const answer='{{ 初值 }} → {{end_2}}，差 {{ end_2 - 初值 }}，和 {{初值+end_2}}，比 {{end_2/初值}}，积 {{offset * end_2}}';
    const expected='0.1 → 0.3，差 0.2，和 0.4，比 3，积 -0.6';
    assert.equal(render('报告变化',{answer},facts),expected);
    const question='JSON，数值字段为 final，字符串字段为 note。';
    const result={numbers:{final:'end_2'},strings:{note:answer}};
    assert.deepEqual(JSON.parse(render(question,result,facts)),{final:0.3,note:expected});
    for(const ref of ['end_2-初值','{{end_2-初值}}',0.2])
        assert.equal(render(question,{...result,numbers:{final:ref}},facts),undefined);
});

test('derived prose preserves adjacent values and small decimal differences without fixed rounding',()=>{
    const facts={one:1,next:1.0000000000000002,small:2e-16,tiny:1e-200,three:3,zero:0};
    const answer='{{next-one}} {{one+small}} {{tiny*three}} {{one/three}} {{zero/three}} {{next-next}}';
    assert.equal(render('报告差值',{answer},facts),'2e-16 1.0000000000000002 3e-200 0.3333333333333333 0 0');
    const limits={negative:-1,min:Number.MIN_VALUE,max:Number.MAX_SAFE_INTEGER};
    assert.equal(render('报告结果',{answer:'{{min/negative}} {{max*negative}}'},limits),'-5e-324 -9007199254740991');
});

test('prose rejects malformed formulas, unsafe arithmetic and unverified operands in either format',()=>{
    const facts=Object.assign(Object.create({other:2}),{a:1,b:2,zero:-0,nil:null,word:'2',flag:true,part:0.1,
        inf:Infinity,nan:NaN,large:Number.MAX_SAFE_INTEGER,unsafe:2**53,tiny:Number.MIN_VALUE,2:2});
    Object.defineProperty(facts,'getter',{get(){assert.fail('Scalar lookup must not run accessors')}});
    for(const expr of ['a+2','2-a','a+b+a','a+(b)','a+{{b}}','a**b','a.b','a++b','a/','-a','a+f()',
        'a+other','other+b','a*getter','a+missing','nil*a','a+word','a+flag','inf-a','a/nan','a/zero','a/tiny',
        'tiny/b','large+a','large+part','unsafe-a','a+unsafe']){
        const answer='{{a}}，{{'+expr+'}}';
        assert.equal(render('报告结果',{answer},facts),undefined,expr);
        assert.equal(render('JSON value, note',{numbers:{value:'a'},strings:{note:answer}},facts),undefined,expr);
    }
    for(const ref of ['other','getter'])
        assert.equal(render('JSON value',{numbers:{value:ref}},facts),undefined);
});

test('Simpson reversal, balanced stratum weights, sample SE and independent units',()=>{
    const text = 'site,g,y,id\nS1,A,1,A1\nS1,A,1,A1\nS1,A,3,A2\nS1,A,3,A3\nS1,B,0,B1\nS1,B,2,B2\n'+
        'S2,A,10,A4\nS2,A,12,A5\nS2,B,9,B3\nS2,B,9,B4\nS2,B,11,B5\nS2,B,11,B6\n';
    const [r] = evaluate(text,[{...contrast,unit:'id'}]);
    assert.equal(r.audit.usedRows,12);
    assert.equal(r.audit.unitCount,11);
    assert.equal(r.audit.repeatedUnitRows,1);
    assert(r.limitations.some(x=>x.includes('伪重复')));
    near(r.scalars.aMean,5); near(r.scalars.bMean,7); near(r.scalars.difference,2);
    near(r.equalWeightDifference,-1); near(r.equalWeightSE,Math.sqrt(2/3));
    assert.deepEqual(r.directions,{positive:0,negative:2,zero:0,oppositeOverall:2,oppositeEqualWeight:0});
    assert.equal(r.sharedStrata,2);
    assert.deepEqual(r.strata.map(s=>[s.key[0],s.aLine,s.bLine]),[['S1',2,6],['S2',8,10]]);
    assert.equal(r.overall.a.min,1); assert.equal(r.overall.a.max,12);
    assert.equal(r.matched.a.n,6);
});

test('threshold boundary, crossed bins, quoted source lines, filtering and incomplete support',()=>{
    const text = 'site;g;temp;y;keep;memo\nX;1;9;2;1;"unrelated\nconfidential"\nX;2;9;4;1;a\n'+
        'X;1;10;9;1;b\nX;3;10;6;1;c\nY;1;10;30;1;d\nY;3;10;NA;1;e\nY;4;10;6;0;f\nX;3;;4;1;g\nX;2;10;8;;h\n';
    const plan = {...contrast,group:{column:'g',threshold:2},strata:[{column:'site'},{column:'temp',bins:[10]}],
        filters:[{column:'keep',op:'eq',value:1},{column:'temp',op:'ne',value:'absent'}]};
    const [r,strict] = evaluate(text,[plan,{...plan,group:{...plan.group,high:'gt'}}]);
    assert.equal(r.audit.rows,9); assert.equal(r.audit.filteredRows,3);
    assert.equal(r.audit.missingFilterRows,2); assert.equal(r.audit.missingRows,1);
    assert.deepEqual(r.audit.missingByColumn,{y:1});
    assert.equal(r.sharedStrata,2); assert.equal(r.unmatchedStrata,1);
    assert.equal(r.matched.a.n,2); assert.equal(r.overall.a.n,3);
    near(r.equalWeightDifference,-0.5); assert.equal(r.equalWeightSE,null);
    const bin = r.strata.find(s=>s.key[1]==='(-inf,10)');
    assert.equal(bin.bLine,4); assert.equal(bin.difference,2);
    assert.equal(r.strata.find(s=>s.key[0]==='Y').difference,null);
    assert.equal(r.directions.oppositeEqualWeight,1);
    assert.equal(strict.sharedStrata,1); assert.equal(strict.unmatchedStrata,2);
    assert(!JSON.stringify(r).includes('confidential'));
});

test('no overlap and one-sided strata remain undefined, not zero',()=>{
    const text = 'site\tg\ty\nP\tA\t3\nQ\tB\t7\nP\tB\tN/A\nP\tC\t8\n';
    const [r] = evaluate(Buffer.concat([Buffer.from([255,254]),Buffer.from(text,'utf16le')]),[contrast],{suffix:'.tsv'});
    assert.equal(r.scalars.difference,4);
    assert.equal(r.audit.otherGroupRows,1);
    assert.equal(r.sharedStrata,0); assert.equal(r.unmatchedStrata,2);
    assert.equal(r.equalWeightDifference,null); assert.equal(r.matched.difference,null);
    assert(r.strata.every(s=>s.difference===null&&s.se===null));
});

test('holdout scores use only training coefficients and the training-mean baseline',()=>{
    const [r] = evaluate('x,y\n0,1\n1,3\n2,5\n3,3\n4,5\n',[fit]);
    assert.deepEqual(r.model,{slope:2,intercept:1});
    assert.equal(r.train.n,3); assert.equal(r.validation.n,2);
    assert.equal(r.scalars.testR2,-15); assert.equal(r.scalars.testRMSE,4);
    assert.equal(r.validation.bias,4); assert.equal(r.scalars.trainMAE,0);
    assert.equal(r.baseline.constant,3); near(r.baseline.rmse,Math.SQRT2);
    assert.equal(r.baseline.r2,-1); assert.equal(r.baseline.mae,1);
    assert.equal(r.drift.outsideTrainX,2); assert.equal(r.drift.rmseRatio,null);
    assert.equal(r.drift.largestErrorLine,5); near(r.drift.rmseMinusBaseline,4-Math.SQRT2);
});

test('split precedes incomplete-case deletion and a changed holdout cannot affect training',()=>{
    const train = 'x,y,phase\n0,1,A\n0.5,,B\n1,3,A\n2,4,B\n2.5,6,B\n3,7,A\n';
    const plan = {...fit,split:{mode:'group',column:'phase',heldOut:['C']}};
    const first = evaluate(train+'4,10,C\n5,12,C\n6,15,C\n7,17,C\n',[fit,plan]);
    const second = evaluate(train+'4,1000,C\n5,,C\n6,1500,C\n7,1700,C\n',[fit,plan]);
    for (const [i,r] of first.entries()){
        assert.equal(r.train.n,5); assert.equal(r.validation.n,4);
        assert.equal(r.audit.missingRows,1); assert.equal(second[i].audit.missingRows,2);
        assert.deepEqual(r.train,second[i].train); assert.deepEqual(r.model,second[i].model);
        assert.equal(r.baseline.constant,second[i].baseline.constant);
        assert(second[i].drift.rmseRatio>r.drift.rmseRatio);
    }
});

test('time holdout respects timezone ties and validation-only constants',()=>{
    const text = 'x,y,t\n2,8,2026-01-03T00:00:00Z\n0,1,2026-01-01T00:00:00Z\n'+
        '3,8,2026-01-03T01:00:00+01:00\n1,3,2026-01-02T00:00:00Z\n4,8,2026-01-04T00:00:00Z\n';
    const timed = split=>({...fit,split:{mode:'time',column:'t',...split}});
    const [ratio,bound] = evaluate(text,[timed({trainFraction:0.6}),timed({cutoff:'2026-01-03T00:00:00Z'})]);
    assert.deepEqual(ratio.model,bound.model);
    assert.equal(ratio.train.n,2); assert.equal(ratio.validation.n,3);
    assert.equal(ratio.split.trainMaxTime,'2026-01-02T00:00:00Z');
    assert.equal(ratio.split.validationMinTime,'2026-01-03T00:00:00Z');
    assert.equal(ratio.validation.r2,null); assert.equal(ratio.baseline.r2,null);
    evaluate(text,[timed({cutoff:'2026-01-03'}),timed({cutoff:10})],{invalid:true});
});

test('closed plans reject unknown fields, target leakage, bad bins and repeated units across the split',()=>{
    const data='x,y,site,g\n0,1,P,A\n1,2,Q,A\n2,3,P,B\n3,4,Q,B\n';
    evaluate(data,[
        {...fit,split:{mode:'row',trainFraction:true}}, {...fit,split:{mode:'group',column:'g',heldOut:['D']}},
        {...fit,unit:'site'}, {...fit,split:{mode:'time',column:'y',cutoff:3}}, {...fit,x:'y'},
        {...fit,filters:[{column:'y',op:'gte',value:2}]}, {...fit,filters:[{column:'x',op:'lt',value:'2'}]},
        {...fit,x:'X'}, {...fit,code:'return 1'}, {...contrast,group:{column:'g',values:['A','A']}},
        {...contrast,group:{column:'g',values:['A','B'],threshold:2}}, {...contrast,strata:[{column:'g'}]},
        {...contrast,strata:[{column:'site',bins:[1,1]}]}, {...contrast,strata:[{column:'site',bins:[3,2]}]},
        {...contrast,strata:[{column:'site',unknown:'x'}]}, {...contrast,group:{column:'g',values:['A',2]}}
    ],{invalid:true});
    evaluate(data,[fit],{digest:'0'.repeat(64),invalid:true});
    evaluate(data,[fit],{suffix:'.xlsx',invalid:true});
});

test('malformed input, nonfinite data and singular training design fail without echoing cells',()=>{
    for(const text of ['x,y,y\n1,2,3\n','x,y\n1,2,3\n','x,y\n1,"2\n','x,\n1,2\n',
        'x,y\n1,Inf\n2,4\n3,5\n4,8\n','x,y\n1,privateCell\n2,3\n3,4\n4,8\n','x,y\n1,2\n1,3\n2,3\n3,4\n']){
        const [out]=evaluate(text,[fit],{invalid:true});
        assert(!out.error.includes('privateCell'));
    }
});

test('large CSV is not truncated at the notebook import limit and evidence remains bounded',()=>{
    const text='site,g,y\n'+Array.from({length:20},(_,i)=>'s'+i+',A,1\ns'+i+',B,2\n').join('').repeat(5100);
    const [r]=evaluate(text,[contrast]);
    assert.equal(r.audit.usedRows,204000); assert.equal(r.scalars.aN,102000);
    assert.equal(r.equalWeightDifference,1); assert.equal(r.sharedStrata,20);
    assert.equal(r.strata.length+r.omittedStrata,20); assert(r.strata.length<=8);
});

test('time cutoff on a large numeric axis remains stable with missing dates and out-of-order rows',()=>{
    const text = 'stamp,y,unit\n1700000003,8.5,T1\n1700000000,1,U1\n,55,M\n1700000002,6,U2\n'+
        '1700000001,3.5,U2\n1700000004,11,T2\n';
    const [r] = evaluate(text,[{method:'holdout',x:'stamp',y:'y',unit:'unit',
        split:{mode:'time',column:'stamp',cutoff:1700000003}}]);
    assert.equal(r.model.slope,2.5);
    assert.equal(r.model.intercept,1-2.5*1700000000);
    assert.equal(r.scalars.testRMSE,0);
    assert.equal(r.audit.repeatedUnitRows,1);
    assert.deepEqual(r.audit.missingByColumn,{stamp:1});
    assert.equal(r.split.trainMaxTime,1700000002);
    assert.equal(r.split.validationMinTime,1700000003);
});

test('global byte, row and cell guards apply even when filters would select nothing',()=>{
    const excluded = {...fit,filters:[{column:'x',op:'gt',value:10}]};
    const fail = text=>evaluate(text,[excluded],{invalid:true})[0].error;
    assert.match(fail(Buffer.alloc(32*1024*1024+1)),/32 MiB/);
    assert.match(fail('x,y\n'+'0,1\n'.repeat(1000001)),/100 万行/);
    const header=['x','y',...Array.from({length:198},(_,i)=>'field'+i)].join(',');
    assert.match(fail(header+'\n'+('0,1'+','.repeat(198)+'\n').repeat(40001)),/800 万/);
});

test('equal decimal means do not manufacture a reversed stratum under either row order',()=>{
    for (const sequence of ['U,A,0.2\nU,A,0.4\nU,A,0.3\n','U,A,0.4\nU,A,0.3\nU,A,0.2\n']){
        const [r] = evaluate('site,g,y\n'+sequence+'U,B,0.3\nU,B,0.3\nU,B,0.3\nV,A,0\nV,B,1\n',[contrast]);
        const neutral = r.strata.find(row=>row.key[0]==='U');
        assert.equal(neutral.aMean,0.3);
        assert.equal(neutral.difference,0);
        assert.equal(r.equalWeightDifference,0.5);
        assert.deepEqual(r.directions,{positive:1,negative:0,zero:1,oppositeOverall:0,oppositeEqualWeight:0});
    }
});

test('fractional stratum contrasts cancel before rounding when their equal-weight sum is zero',()=>{
    const thirds = ['A','B','C'].map(k=>k+',A,0\n'+k+',B,1\n'+k+',B,0\n'+k+',B,0\n').join('');
    const [r] = evaluate('site,g,y\n'+thirds+'D,A,1\nD,B,0\n',[contrast]);
    assert.equal(r.equalWeightDifference,0);
    assert.equal(r.overall.difference,0.05);
    assert.equal(r.directions.oppositeOverall,1);
    assert.equal(r.directions.oppositeEqualWeight,0);
});

test('genuine tiny differences, adjacent floats and small sample errors remain visible',()=>{
    const [r] = evaluate('site,g,y\nS,A,1\nS,B,1.0000000000000002\n'+
        'T,A,1e-200\nT,A,3e-200\nT,B,0\nT,B,0\n'+
        'U,A,10000000000000000\nU,B,10000000000000001\n',[contrast]);
    const layer = id => r.strata.find(row=>row.key[0]===id);
    assert.equal(layer('S').difference,2e-16);
    assert.equal(layer('T').difference,-2e-200);
    assert.equal(layer('T').se,1e-200);
    assert.equal(layer('U').difference,1);
    assert.equal(r.directions.positive,2);
    assert.equal(r.directions.negative,1);
});

test('nonzero numeric underflow fails closed while genuine signed and exponent zeros are valid',()=>{
    for(const literal of ['1e-600','-2.5E-700','0.0001e-500']){
        const [r] = evaluate('site,g,y\nS,A,'+literal+'\nS,B,0\n',[contrast],{invalid:true});
        assert.match(r.error,/下溢/);
    }
    const [bad] = evaluate('x,y\n0,1\n1,2\n2,3\n3,1e-600\n4,4\n',[fit],{invalid:true});
    assert.match(bad.error,/下溢/);
    const [r] = evaluate('site,g,y\nS,A,-0.00E-600\nS,B,0e+555\n',[contrast]);
    assert.equal(r.directions.zero,1);
    const [small] = evaluate('site,g,y\nS,A,0\nS,B,5e-324\n',[contrast]);
    assert.equal(small.overall.difference,Number.MIN_VALUE);
    evaluate('site,g,y\nS,A,5e-324\nS,B,6e-324\n',[contrast],{invalid:true});
});

const events = {method:'coincidence',y:'y',threshold:5,high:'gte',unit:'id',period:'p',occasion:'t',minimumUnits:2};
const matches = {method:'paired',y:'y',unit:'id',period:'p',condition:'t',values:[2,1]};

test('simultaneous high units count once per period and occasion, keeping strict thresholds and source lines',()=>{
    const table='id,p,t,y,keep\nprivate,P,2,0,1\nprivate,P,2,5,1\nprivate,P,2,7,1\nB,P,2,5,1\n'+
        'C,P,3,6,1\nB,Q,2,5,1\nB,Q,3,1,1\nD,R,4,NA,1\nC,Q,2,7,0\n';
    const plan={...events,filters:[{column:'keep',op:'eq',value:1}]};
    const [r,s]=evaluate(table,[plan,{...plan,high:'gt'}]);
    assert.deepEqual(r.scalars,{units:3,periods:2,occasions:4,highRows:5,highPeriods:2,highOccasions:3,
        sharedOccasions:1,sharedPeriods:1,maxSimultaneousUnits:2,duplicateRows:2,rows:9,usedRows:7});
    assert.deepEqual(r.proof[0],{lines:[3,5],units:2,highUnits:2,shared:true});
    assert.equal(r.omittedProof,0);
    assert.equal(r.audit.missingRows,1);
    assert.equal(s.sharedOccasions,0);
    assert.equal(s.highRows,2);
    assert.equal(s.highPeriods,1);
    assert.equal(s.maxSimultaneousUnits,1);
    assert(!JSON.stringify(r).includes('private'));
});

test('paired responses use ordered conditions and exact keys, expose both unit and pair weighting',()=>{
    const table='id,p,t,y\nprivate,M,1,3\nB,M,1,7\nprivate,N,2,3\nC,O,1,12\nprivate,M,2,5\n'+
        'private,N,1,3\nB,M,2.0,1\nC,P,2,8\nD,O,2,2\nC,O,2,NA\nC,O,4,0\nB,,2,1\n';
    const [r,s]=evaluate(table,[matches,{...matches,values:[1,2]}]);
    assert.deepEqual(r.scalars,{pairs:3,units:4,unitsWithPairs:2,maxPairsPerUnit:2,unpaired:3,
        onlyA:2,onlyB:1,positive:1,negative:1,zero:1,nonPositive:2,nonNegative:2,
        aMean:3,bMean:13/3,difference:4/3,equalUnitDifference:2.5,rows:12,usedRows:9});
    assert.deepEqual(r.audit.missingByColumn,{y:1,p:1});
    assert.equal(r.audit.otherGroupRows,1);
    assert.deepEqual(r.proof[0],{aLine:6,bLine:2,difference:-2});
    assert(r.proof.some(p=>p.aLine===null&&p.bLine===5&&p.difference===null));
    assert.equal(s.difference,-4/3);
    assert.equal(s.equalUnitDifference,-2.5);
    assert(!JSON.stringify(r).includes('private'));
});

test('unmatched and duplicate pair keys are never silently imputed or averaged',()=>{
    const table='id,p,t,y\nA,M,before,1\nA,N,after,2\nB,M,after,3\n';
    const plan={...matches,values:['before','after']};
    const [r]=evaluate(table,[plan]);
    assert.equal(r.pairs,0);
    assert.equal(r.unpaired,3);
    assert.equal(r.difference,null);
    assert.equal(r.equalUnitDifference,null);
    for(const extra of ['A,M,before,1\n','B,M,after,NA\n']) {
        const [err]=evaluate(table+extra,[plan],{invalid:true});
        assert.match(err.error,/重复/);
    }
    const [s]=evaluate(table+'A,M,before,4\nA,M,after,2\n',[{...plan,filters:[{column:'y',op:'lt',value:4}]}]);
    assert.equal(s.difference,1);
    assert.equal(s.pairs,1);
});

test('new event plans reject invalid types, duplicate columns, ambiguous comparisons and hash mismatches',()=>{
    const table='id,p,t,y\nA,M,1,1\nA,M,2,2\n';
    evaluate(table,[{...events,minimumUnits:true},{...events,minimumUnits:0},{...events,high:'lt'},
        {...events,threshold:'5'},{...events,occasion:'p'},{...matches,values:[1,1]},
        {...matches,values:['1',2]},{...matches,period:'id'},{...matches,impute:true}],{invalid:true});
    evaluate(table,[matches,events],{invalid:true,digest:'0'.repeat(64)});
});

test('paired and coincidence analyses include evidence after row 200000 and cap disclosures',()=>{
    const n=100000;
    const text='id,p,t,y\n'+Array.from({length:n},(_,i)=>'A,'+i+',2,4\nA,'+i+',1,4\n').join('')+
        'A,X,2,8\nB,X,2,7\nA,X,1,0\n';
    const [r,s]=evaluate(text,[events,matches]);
    assert.equal(r.usedRows,200003);
    assert.equal(r.sharedOccasions,1);
    assert.deepEqual(r.proof[0].lines,[200002,200003]);
    assert.equal(r.omittedProof,200002-8);
    assert.equal(s.pairs,100001);
    assert.equal(s.difference,-8/100001);
    assert.equal(s.nonNegative,100000);
    assert.deepEqual(s.proof[0],{aLine:200002,bLine:200004,difference:-8});
    assert.equal(s.omittedProof,100002-8);
});
test('training fraction uses exact decimal floor for both time and row boundaries',()=>{
 const csv='x,y,t\n'+Array.from({length:90},(_,i)=>[i,1+2*i,i].join(',')).join('\n')+'\n';
 const runs=evaluate(csv,[{...fit,split:{mode:'row',trainFraction:0.7}},
    {...fit,split:{mode:'time',column:'t',trainFraction:0.7}}]);
 for(const run of runs){
  assert.equal(run.train.n,63);
  assert.equal(run.validation.n,27);
 }
});
test('physical cut points cannot silently turn small integer category codes into one level',()=>{
 const csv='g,site,y\nA,0,2\nB,0,1\nA,1,3\nB,1,0\nA,2,4\nB,2,5\n';
 const byCode={method:'stratified',group:{column:'g',values:['A','B']},strata:[{column:'site'}],y:'y'};
 const [exact]=evaluate(csv,[byCode]);
 const [rebinned]=evaluate(csv,[{...byCode,strata:[{column:'site',bins:[80,160]}]}],{invalid:true});
 assert.equal(exact.sharedStrata,3);assert.match(rebinned.error,/分箱/);
});
