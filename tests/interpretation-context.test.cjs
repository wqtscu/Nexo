const test = require('node:test');
const assert = require('node:assert/strict');
const {buildInterpretationContext} = require('../app/analysis/interpretation-context.cjs');

function report() {
  return {schema_version:1,scope:'figure',plot_type:'raincloud',available:true,source_count:1,
    data_scope:'complete source records after stored filters',sources:[{dataset_id:'penguins',title:'Palmer Penguins',
      source_url:'https://allisonhorst.github.io/palmerpenguins/',license:'CC0',derived:false,steps:[
        {method:'complete_case',used_rows:342,omitted_count:2},
        {method:'descriptive_summary',used_rows:342,missing_rows:2,sd_ddof:1,n_scope:'complete_source_records',
          fields:[{column:'body_mass_g',n:342,min:2700,max:6300,mean:4201.754385964912,sd:801.954535698095}],
          groups:[{values:['Adelie'],n:151,fields:[{column:'body_mass_g',n:151,mean:3700.662251655629}]}],
          inference_performed:false,fit_performed:false}]}],limitations:['No automatic significance or causal inference.']};
}

test('Interpretation passes verified aggregate values and source identity, not rows or paths', () => {
  const value = report(), source = value.sources[0], step = source.steps[1];
  value.credentials = 'api-secret'; value.path = '/private/secret.csv'; value.rows = [{unique:12345678}];
  source.raw_rows = [{unique:12345678}]; source.metadata = {credential:'api-secret'};
  step.omitted_rows = [12345678]; step.fields[0].private_data = 'api-secret';
  const out = buildInterpretationContext(value), text = JSON.stringify(out);
  assert(!text.includes('api-secret')); assert(!text.includes('12345678')); assert(!text.includes('/private/'));
  assert.equal(out.sources[0].steps[1].fields[0].mean, 4201.75439);
  assert.equal(out.sources[0].steps[1].groups[0].n, 151);
  assert.equal(out.sources[0].steps[1].inference_performed, false);
  assert.equal(out.sources[0].source_url, source.source_url);
});

test('Forest estimate count and declared SD semantics survive serialization', () => {
  const value = report(); value.plot_type = 'forest';
  value.sources[0].derived = true;
  value.sources[0].declared_statistics = {interval:'mean ± sample SD; NOT CI',n_by_species:{Adelie:151},hidden_secret:'remove'};
  value.sources[0].steps[1].n_scope = 'supplied_estimate_rows_not_underlying_sample_size';
  value.sources[0].steps[1].used_rows = 3;
  const out = buildInterpretationContext(value);
  assert.match(out.sources[0].declared_statistics.interval, /NOT CI/);
  assert.equal(out.sources[0].declared_statistics.n_by_species.Adelie, 151);
  assert.match(out.sources[0].steps[1].n_scope, /not_underlying/);
  assert(!JSON.stringify(out).includes('remove'));
});

test('Bounded context stays valid JSON, flags omissions and prefers descriptive summaries', () => {
  const value = report(), template = value.sources[0];
  value.sources = Array.from({length:6}, (_, index) => {
    const src = structuredClone(template); src.dataset_id = 'public-'+index;
    src.steps[1].groups = Array.from({length:30}, (_, group) => ({values:['group-'+group+'x'.repeat(300)],n:50,fields:Array.from({length:12}, () => ({column:'measurement'.repeat(30),n:50,mean:10.123456789,median:10,min:1,max:20,sd:2}))}));
    src.steps.push(...Array.from({length:20}, () => ({method:'direct measured values',series:'group'.repeat(100),n:50})));
    return src;
  });
  for (const maxChars of [512,2000,9000]) {
    const out = buildInterpretationContext(value, {maxChars});
    assert(JSON.stringify(out).length <= maxChars);
    assert(out.context_truncated); assert.doesNotThrow(() => JSON.parse(JSON.stringify(out)));
    if (maxChars === 9000) {
      assert(out.sources.length > 0);
      assert(out.sources.every(src => src.steps.some(step => step.method === 'descriptive_summary')));
    }
  }
});

test('Different sources are never pooled, and invalid reports cannot imply results', () => {
  const value = report(); value.sources.push({...structuredClone(value.sources[0]),dataset_id:'second'});
  const out = buildInterpretationContext(value);
  assert.deepEqual(out.sources.map(src => src.dataset_id), ['penguins','second']);
  assert.equal(out.sources[0].steps[1].used_rows, 342);
  for (const invalid of [null,{},[],{schema_version:1,scope:'unknown',available:true}]) assert.equal(buildInterpretationContext(invalid).available,false);
  assert.throws(() => buildInterpretationContext(value,{maxChars:20}),RangeError);
});

test('Dataset scope, null SD and non-finite safeguards are preserved', () => {
  const value = report(); value.scope = 'dataset'; value.sources[0].steps[1].fields[0].sd = null;
  value.sources[0].steps[1].fields.push({column:'invalid',mean:NaN,sd:Infinity});
  const out = buildInterpretationContext(value);
  assert.equal(out.scope,'dataset'); assert.equal(out.sources[0].steps[1].fields[0].sd,null);
  assert.equal(out.sources[0].steps[1].fields[1].mean,null);
  assert.equal(out.sources[0].steps[1].fields[1].sd,null);
});

test('Battery coordinate endpoints keep axis units and coordinate-only sample meaning', () => {
  const value = report(); value.plot_type = 'gcd';
  value.sources[0].steps = [{method:'plotted_coordinate_summary',scope:'figure_plotted_coordinates',used_rows:500,
    n_scope:'plot_coordinates_not_independent_samples',endpoint_order:'saved curve order',
    groups:[{values:['discharge'],axis:'left',x_label:'Capacity (mAh)',y_label:'Voltage (V)',derived:false,n:500,
      fields:[{column:'y',role:'plotted_coordinate',n:500,first:4.1694,last:2.5,min:2.5,max:4.1694,mean:3.7}]}]}];
  const out = buildInterpretationContext(value), method = out.sources[0].steps[0];
  assert.match(method.n_scope,/not_independent/); assert.equal(method.groups[0].y_label,'Voltage (V)');
  assert.equal(method.groups[0].fields[0].first,4.1694); assert.equal(method.groups[0].fields[0].last,2.5);
  assert.equal(method.groups[0].derived,false); assert(!('sd' in method.groups[0].fields[0]));
});

test('Query catalog and grouped Pearson coefficients remain bounded and source-specific',()=>{
 const {buildInterpretationContext}=require('../app/analysis/interpretation-context.cjs');
 const report={schema_version:1,scope:'dataset',available:true,sources:[{dataset_id:'only-source',query_catalog:{fields:[{column:'group',numeric:false,categories:['A','B'],categories_truncated:true}],fields_truncated:false},steps:[{method:'query_pearson',used_rows:7,groups:[{values:['A'],n:7,coefficients:[{x_column:'x',y_column:'y',r:.75}]}]}]}]};
 const context=buildInterpretationContext(report);assert.equal(context.sources[0].steps[0].groups[0].coefficients[0].r,.75);assert.equal(context.sources[0].query_catalog.fields[0].categories_truncated,true);
 const {buildInterpretation}=require('../app/analysis/interpretation-service.cjs');
 const content=JSON.parse(buildInterpretation('解释结果',{interpretation:context},'deepseek-flash').messages[1].content);
 assert.equal(content.interpretation.sources[0].query_catalog,undefined);assert(context.sources[0].query_catalog);
});
