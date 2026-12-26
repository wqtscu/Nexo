import copy,csv,hashlib,json,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from lab_store import Store,run

class StructuredTests(unittest.TestCase):
 def setUp(self):
  build=ROOT/'build/lab-structured-tests';build.mkdir(parents=True,exist_ok=True)
  self.temp=tempfile.TemporaryDirectory(prefix='research-structured-',dir=build);self.root=Path(self.temp.name)
  self.project=self.call('record',kind='project',payload={'name':'Synthetic structured QA'})['id']
 def tearDown(self):self.temp.cleanup()
 def call(self,method,**p):
  if hasattr(self,'project'):p.setdefault('project_id',self.project)
  return run({'root':str(self.root/'lab'),'method':method,'params':p})
 def structured(self):return {'schemaVersion':1,'domain':'battery','role':'researcher','sampleId':'SIM-01','experimentalUnitId':'','replicateKind':'unknown','fields':{'activeMass':1.5,'temperature':None},'steps':[{'id':'s1','type':'mix','values':{'duration':3},'observation':'Synthetic only'},{'id':'s2','type':'heat','values':{'temperature':80},'observation':''}]}
 def record(self,structured=None):return self.call('record',kind='experiment',payload={'name':'=Dangerous spreadsheet text','notes':'Original free text','structuredExperiment':structured or self.structured()})
 def data(self,content='x,y,z\n1,2,\n2,4,hello\n3,6,3\n4,,4\n'):
  file=self.root/'raw.csv';file.write_text(content);return self.call('structured_import',path=str(file))['dataset']
 def test_catalog_and_types(self):
  self.assertEqual({d['id'] for d in self.call('structured_catalog')['domains']},{'battery','corrosion','general'})
  r=self.record();self.assertEqual(r['payload']['structuredExperiment']['fields']['activeMass'],1.5);self.assertIsNone(r['payload']['structuredExperiment']['fields']['temperature'])
  for fields in ({'activeMass':'1.5'},{'activeMass':True},{'activeMass':float('inf')},{'activeMass':{'value':1,'unit':'g'}},{'notKnown':1},{'cellType':'made-up'}):
   s=self.structured();s['fields']=fields
   with self.assertRaises((ValueError,TypeError)):self.record(s)
 def test_step_order_and_validation(self):
  r=self.record();self.assertEqual([s['id'] for s in r['payload']['structuredExperiment']['steps']],['s1','s2'])
  for mutate in (lambda s:s['steps'].append(copy.deepcopy(s['steps'][0])),lambda s:s['steps'][0].update(type='immerse'),lambda s:s.update(replicateKind='invalid'),lambda s:s.update(schemaVersion=True)):
   s=self.structured();mutate(s)
   with self.assertRaises(ValueError):self.record(s)
 def test_database_import_explicit_link_and_isolation(self):
  d=self.data();r=self.record();state=self.call('structured_state');self.assertEqual(state['datasets'][0]['linkedRecords'],[])
  self.assertEqual(self.call('structured_import',path=str(self.root/'raw.csv'))['dataset']['id'],d['id'])
  l=self.call('structured_link',record_id=r['id'],dataset_id=d['id']);self.assertEqual(l['payload']['record_revision'],1)
  self.assertEqual(self.call('structured_link',record_id=r['id'],dataset_id=d['id'])['id'],l['id'])
  self.assertEqual(self.call('history',id=r['id'])['revisions'][-1]['revision'],1)
  self.assertEqual(self.call('structured_state')['datasets'][0]['linkedRecords'][0]['id'],r['id'])
  other=self.call('record',kind='project',project_id=None,payload={'name':'Other'})['id']
  for method,params in [('structured_link',dict(record_id=r['id'],dataset_id=d['id'])),('structured_preview',dict(dataset_id=d['id'])),('structured_export',dict(record_ids=[r['id']]))]:
   with self.assertRaises(ValueError):self.call(method,project_id=other,**params)
 def test_archive_hash_and_original(self):
  d=self.data();before=(self.root/'raw.csv').read_bytes();self.call('structured_analyze',dataset_id=d['id']);self.assertEqual(before,(self.root/'raw.csv').read_bytes())
  a=next(r for r in self.call('state')['records'] if r['kind']=='asset');file=self.root/'lab'/a['payload']['relative_path'];file.chmod(0o600);file.write_text('x,y\n9,9\n')
  with self.assertRaisesRegex(ValueError,'校验失败'):self.call('structured_preview',dataset_id=d['id'])
 def test_descriptive_missingness_and_pearson(self):
  d=self.data();out=self.call('structured_analyze',dataset_id=d['id'],mode='pearson',x='x',y='y');self.assertEqual(out['correlation']['n'],3);self.assertAlmostEqual(out['correlation']['r'],1);self.assertEqual(out['correlation']['excluded'],1);self.assertFalse(out['modelTrained'])
  z=next(s for s in out['summary'] if s['field']=='z');self.assertEqual((z['missing'],z['nonNumeric'],z['n']),(1,1,2));self.assertEqual(z['mean'],3.5)
  d=self.data('x,y\n1,2\n1,3\n1,4\n');self.assertIsNone(self.call('structured_analyze',dataset_id=d['id'],mode='pearson',x='x',y='y')['correlation']['r'])
  d=self.data('x,y\n1,2\n2,4\n');self.assertIsNone(self.call('structured_analyze',dataset_id=d['id'],mode='pearson',x='x',y='y')['correlation']['r'])
  with self.assertRaises(ValueError):self.call('structured_analyze',dataset_id=d['id'],mode='regression')
 def test_extreme_finite_analysis(self):
  d=self.data('x,y\n1e308,1e308\n-1e308,-1e308\n0,0\n');out=self.call('structured_analyze',dataset_id=d['id'],mode='pearson',x='x',y='y');self.assertAlmostEqual(out['correlation']['r'],1);json.dumps(out,allow_nan=False)
 def test_export_roundtrip_provenance_and_no_imputation(self):
  r=self.record();d=self.data();self.call('structured_link',record_id=r['id'],dataset_id=d['id']);out=self.call('structured_export');folder=Path(out['directory']);doc=json.loads((folder/'experiment.json').read_text());self.assertEqual(doc['records'][0]['payload'],r['payload']);self.assertEqual(len(doc['datasets'][0]['sha256']),64)
  rows=list(csv.DictReader((folder/'records.csv').read_text().splitlines()));self.assertEqual(rows[0]['name'],"'=Dangerous spreadsheet text")
  steps=list(csv.DictReader((folder/'steps.csv').read_text().splitlines()));self.assertEqual([s['step_id'] for s in steps],['s1','s2']);fields=list(csv.DictReader((folder/'fields.csv').read_text().splitlines()));mass=next(f for f in fields if f['field']=='activeMass');self.assertEqual(mass['unit'],'mg');self.assertEqual(mass['value'],'1.5')
  missing=next(f for f in fields if f['field']=='temperature' and not f['step_id']);self.assertEqual((missing['value'],missing['null'],missing['absent']),('','True','False'))
  links=list(csv.DictReader((folder/'links.csv').read_text().splitlines()));self.assertEqual(links[0]['sha256'],doc['datasets'][0]['sha256'])
 def test_feature_package_preserves_each_confirmed_dataset_version(self):
  old=self.data('cycle,voltage_V\n1,2\n2,4\n');older=self.record()
  self.call('structured_link',record_id=older['id'],dataset_id=old['id'])
  old_report=self.call('structured_analyze',dataset_id=old['id'])
  replacement=self.data('cycle,voltage_V\n1,3\n2,5\n')
  store=Store(self.root/'lab')
  try:
   with store.db:
    new=store.put('dataset',replacement['payload'],self.project,old['id'],old['revision'],origin='import')
  finally:store.close()
  newer=self.record()
  self.call('structured_link',record_id=newer['id'],dataset_id=new['id'])
  new_report=self.call('structured_analyze',dataset_id=new['id'])
  legacy=self.record()
  store=Store(self.root/'lab')
  try:
   with store.db:
    store.put('record_file',{'record_id':legacy['id'],'dataset_id':new['id']},self.project)
  finally:store.close()
  path=Path(self.call('structured_export',record_ids=[older['id']])['directory'])
  older_only=json.loads((path/'experiment.json').read_text())
  self.assertEqual([item['record']['revision'] for item in older_only['datasets']],[1])
  self.assertEqual([item['report']['analysisId'] for item in older_only['analyses']],[old_report['analysisId']])
  out=self.call('structured_export')
  folder=Path(out['directory'])
  manifest=json.loads((folder/'experiment.json').read_text())
  self.assertEqual(out['datasetCount'],2)
  self.assertEqual({item['report']['analysisId'] for item in manifest['analyses']},{old_report['analysisId'],new_report['analysisId']})
  versions={item['record']['revision']:item for item in manifest['datasets']}
  self.assertEqual(set(versions),{1,2})
  paths=set()
  for version,values,report in [(1,[2,4],old_report),(2,[3,5],new_report)]:
   item=versions[version]
   self.assertEqual(item['record']['id'],old['id'])
   self.assertEqual(item['sha256'],report['sha256'])
   for member in item['exports']:
    filename=member['path']
    self.assertNotIn(filename,paths)
    paths.add(filename)
    data=(folder/filename).read_bytes()
    self.assertEqual(hashlib.sha256(data).hexdigest(),member['sha256'])
    if member['format']=='application/json':
     parsed=json.loads(data)
     self.assertEqual(parsed['dataset_revision'],version)
     self.assertEqual(parsed['source_sha256'],report['sha256'])
     self.assertEqual([float(row['voltage_V']) for row in parsed['rows']],values)
  with (folder/'links.csv').open() as stream:
   rows={link['record_id']:link for link in csv.DictReader(stream)}
  for record,version,report in [(older,1,old_report),(newer,2,new_report),(legacy,2,new_report)]:
   self.assertEqual(rows[record['id']]['target_revision'],str(version))
   self.assertEqual(rows[record['id']]['sha256'],report['sha256'])
 def test_feature_package_reads_a_consistent_snapshot_during_linking(self):
  dataset=self.data()
  record=self.record()
  list_records=Store.list
  linked=False
  def list_with_concurrent_link(store,project=None,kind=None):
   nonlocal linked
   if project==self.project and kind=='record_file' and not linked:
    linked=True
    self.call('structured_link',record_id=record['id'],dataset_id=dataset['id'])
   return list_records(store,project,kind)
  with patch.object(Store,'list',list_with_concurrent_link):
   first=self.call('structured_export')
  self.assertTrue(linked)
  self.assertEqual(first['datasetCount'],0)
  self.assertEqual(self.call('structured_export')['datasetCount'],1)
 def test_feature_package_write_failure_cleans_staging_and_retry_parses_once(self):
  import lab_parsers
  dataset=self.data()
  record=self.record()
  self.call('structured_link',record_id=record['id'],dataset_id=dataset['id'])
  prior=Path(self.call('structured_export')['directory'])
  original=(prior/'experiment.json').read_bytes()
  csv_writer=csv.writer
  def fail_after_dataset_is_written(stream,*args,**kwargs):
   if Path(stream.name).name=='fields.csv':
    raise OSError('synthetic disk write failure')
   return csv_writer(stream,*args,**kwargs)
  with patch('lab_structured.csv.writer',side_effect=fail_after_dataset_is_written):
   with self.assertRaisesRegex(OSError,'synthetic disk write failure'):
    self.call('structured_export')
  self.assertEqual(list(prior.parent.iterdir()),[prior])
  self.assertEqual((prior/'experiment.json').read_bytes(),original)
  with patch.object(lab_parsers,'parse',wraps=lab_parsers.parse) as parser:
   self.assertEqual(self.call('structured_export')['datasetCount'],1)
   self.assertEqual(parser.call_count,1)
 def test_pca_dispatch_provenance_and_feature_export(self):
  d=self.call('structured_demo')['dataset'];out=self.call('structured_analyze',dataset_id=d['id'],mode='pca',features=['temperature_C','capacity_mAh']);self.assertEqual(out['pca']['completeRows'],5);self.assertEqual(out['pca']['excludedRows'],1);self.assertEqual(len(out['sha256']),64);self.assertFalse(out['pca']['predictiveValidation']);json.dumps(out,allow_nan=False)
  r=self.record();result=self.call('structured_export',record_ids=[r['id']]);rows=list(csv.DictReader((Path(result['directory'])/'record_features.csv').read_text().splitlines()));self.assertEqual(rows[0]['battery.activeMass [mg]'],'1.5');self.assertEqual(rows[0]['corrosion.exposedArea [cm²]'],'')
 def test_analysis_immutable_persistence_and_export(self):
  d=self.data();r=self.record();self.call('structured_link',record_id=r['id'],dataset_id=d['id'])
  report=self.call('structured_analyze',dataset_id=d['id']);record=next(a for a in self.call('state')['records'] if a['id']==report['analysisId']);self.assertEqual(record['origin'],'computed');self.assertEqual(record['payload']['source_sha256'],report['sha256'])
  out=self.call('structured_export');doc=json.loads((Path(out['directory'])/'experiment.json').read_text());self.assertEqual(doc['analyses'][0]['report'],report);self.assertEqual(out['analysisCount'],1)
  second=self.call('structured_analyze',dataset_id=d['id']);self.assertNotEqual(second['analysisId'],report['analysisId']);self.assertEqual(self.call('history',id=report['analysisId'])['revisions'][0],record)
  for method in ('analysis_dataset','recompute','export_analysis'):
   with self.assertRaises(ValueError):self.call(method,id=report['analysisId'])
  file=self.root/'lab'/record['payload']['report_path'];file.chmod(0o600);file.write_text('{}')
  with self.assertRaisesRegex(ValueError,'校验失败'):self.call('structured_export')
 def test_export_complete_linked_rows_hashes_and_scope(self):
  content='sample_id,capacity_mAh,=header\nA,1,=formula\nA,,normal\nA,3,normal\nB,4,normal\nB,5,normal\nB,6,normal\nC,7,normal\n'
  d=self.data(content);raw=(self.root/'raw.csv').read_bytes();r=self.record();self.call('structured_link',record_id=r['id'],dataset_id=d['id'])
  unlinked=self.data('x,y\n10,11\n12,13\n');out=self.call('structured_export',record_ids=[r['id']]);folder=Path(out['directory']);manifest=json.loads((folder/'experiment.json').read_text());self.assertEqual(len(manifest['datasets']),1);item=manifest['datasets'][0];self.assertEqual(item['record']['id'],d['id']);self.assertEqual(item['exportedRows'],7);self.assertEqual(item['sha256'],hashlib.sha256(raw).hexdigest())
  for file in item['exports']:
   self.assertEqual(hashlib.sha256((folder/file['path']).read_bytes()).hexdigest(),file['sha256']);self.assertIn(str(folder/file['path']),out['files'])
  parsed=json.loads((folder/item['exports'][0]['path']).read_text());self.assertEqual(len(parsed['rows']),7);self.assertEqual(parsed['rows'][1]['capacity_mAh'],'');self.assertEqual(parsed['rows'][-1]['capacity_mAh'],'7');self.assertEqual(parsed['rows'][0]['=header'],'=formula');self.assertEqual(parsed['source_sha256'],item['sha256']);self.assertEqual(parsed['units']['capacity_mAh'],'mAh');self.assertEqual(parsed['dataset_id'],manifest['links'][0]['payload']['dataset_id'])
  csvrows=list(csv.reader((folder/item['exports'][1]['path']).read_text().splitlines()));self.assertEqual(len(csvrows),8);self.assertEqual(csvrows[0][2],"'=header");self.assertEqual(csvrows[1][2],"'=formula");self.assertEqual(csvrows[2][1],'');self.assertIn('not row-to-sample',manifest['provenance']['datasetLinks'])
  self.assertNotIn(unlinked['id'],[i['record']['id'] for i in manifest['datasets']]);asset=next(a for a in self.call('state')['records'] if a['id']==d['payload']['asset_id']);self.assertEqual((self.root/'lab'/asset['payload']['relative_path']).read_bytes(),raw)
 def test_feature_metadata_separates_plans_from_measurements(self):
  r=self.call('record',kind='experiment',origin='ai',state='draft',payload={'name':'Unexecuted plan','status':'planned','entryType':'protocol','structuredExperiment':self.structured()});out=self.call('structured_export',record_ids=[r['id']]);folder=Path(out['directory'])
  for name in ('records.csv','record_features.csv'):
   row=list(csv.DictReader((folder/name).read_text().splitlines()))[0]
   self.assertEqual({key:row[key] for key in ('status','entry_type','kind','origin','review_state')},{'status':'planned','entry_type':'protocol','kind':'experiment','origin':'ai','review_state':'draft'})
  warning=json.loads((folder/'experiment.json').read_text())['provenance']['datasetLinks'];self.assertIn('not predictors',warning);self.assertIn('No automatic feature-to-target row joins',warning)
 def test_literal_candidates_sources_units_zero_existing_and_no_writes(self):
  s=self.structured();s['fields']['temperature']=20
  notes='环境温度 0 °C。活性物质质量: 1.25 mg。电极面积 2 cm2。'
  r=self.call('record',kind='experiment',payload={'name':'Candidate fixture','notes':notes,'structuredExperiment':s,'transcripts':[{'asset_id':'audio-fixture','text':'temperature is 0 degrees Celsius','status':'machine_transcript'}]})
  before=self.call('state');out=self.call('structured_candidates',id=r['id']);after=self.call('state');self.assertEqual(before,after);self.assertEqual(out['recordRevision'],r['revision']);items={c['key']:c for c in out['candidates']};self.assertEqual(items['temperature']['value'],0);self.assertEqual(items['temperature']['existingValue'],20);self.assertEqual(items['activeMass']['value'],1.25);self.assertEqual(items['electrodeArea']['unit'],'cm²');self.assertIn('unitAliasNotice',items['electrodeArea']);self.assertEqual(len(items['temperature']['supportingQuotes']),2)
  for candidate in out['candidates']:
   self.assertEqual(notes[candidate['sourceStart']:candidate['sourceEnd']],candidate['quote'])
  transcript=items['temperature']['supportingQuotes'][1];self.assertEqual(transcript['source'],'transcript:audio-fixture');self.assertEqual(transcript['quote'],'temperature is 0 degrees Celsius')
 def test_candidates_reject_missing_wrong_ambiguous_or_approximate_units(self):
  for notes in ('环境温度 25','环境温度 25 K','活性物质质量 5 mg/mL','环境温度 ~25 °C','环境温度 20–25 °C','环境温度 25 °C ± 2 °C','未测环境温度 25 °C','约环境温度 25 °C','oven temperature is 25 °C'):
   r=self.call('record',kind='experiment',payload={'name':'Reject fixture','notes':notes,'structuredExperiment':self.structured()});self.assertEqual(self.call('structured_candidates',id=r['id'])['candidates'],[],notes)
  r=self.call('record',kind='experiment',payload={'name':'Conflicting fixture','notes':'环境温度 20 °C；环境温度 25 °C','structuredExperiment':self.structured()});result=self.call('structured_candidates',id=r['id']);self.assertEqual(result['candidates'],[]);self.assertTrue(any('多个不同数值' in x for x in result['limitations']))
  cor=self.structured();cor.update(domain='corrosion',fields={},steps=[])
  r=self.call('record',kind='experiment',payload={'name':'Dimensionless boundary','notes':'pH 71','structuredExperiment':cor});self.assertEqual(self.call('structured_candidates',id=r['id'])['candidates'],[])
  with self.assertRaises(ValueError):self.call('structured_candidates',id='unknown-record')
  r=self.call('record',kind='experiment',payload={'name':'Legacy note','notes':'环境温度 25 °C'});self.assertEqual(self.call('structured_candidates',id=r['id'])['candidates'],[])
 def test_summary_median_preserves_subnormal_and_extreme_midpoints(self):
  from table_io import numeric_summary
  tiny=float.fromhex('0x0.0000000000001p-1022');maximum=sys.float_info.max
  for values,expected in [([1e308,1e-308,1e-308],1e-308),([tiny,tiny],tiny),([-maximum,tiny,tiny,maximum],tiny),([maximum,maximum],maximum),([-maximum,-maximum],-maximum),([-maximum,maximum],0),([tiny,2*tiny],2*tiny)]:
   result=numeric_summary(values);self.assertEqual(result['median'],expected,values);json.dumps(result,allow_nan=False)
  d=self.data('x,y\n1e308,1\n1e-308,2\n1e-308,3\n');report=self.call('structured_analyze',dataset_id=d['id']);self.assertEqual(report['summary'][0]['median'],1e-308)
 def test_summary_mean_retains_cancellation_residual_and_safe_overflow(self):
  from table_io import numeric_summary
  maximum=sys.float_info.max
  self.assertEqual(numeric_summary([1e308,1e-308,-1e308])['mean'],1e-308/3)
  self.assertEqual(numeric_summary([maximum,maximum])['mean'],maximum)
  self.assertEqual(numeric_summary([-maximum,-maximum])['mean'],-maximum)
  self.assertEqual(numeric_summary([maximum,-maximum])['mean'],0)
  for values in ([maximum,maximum,-maximum],[1e308,1e-308,-1e308]):json.dumps(numeric_summary(values),allow_nan=False)
 def test_candidate_context_does_not_cross_clause_boundaries(self):
  notes='合成验收记录。用于验证字段、关联与导出，不是真实实验。\n环境温度 28 °C；活性物质质量 4 mg。'
  r=self.call('record',kind='experiment',payload={'name':'GUI disclaimer fixture','notes':notes,'structuredExperiment':self.structured()});out=self.call('structured_candidates',id=r['id']);self.assertEqual({c['key']:c['value'] for c in out['candidates']},{'temperature':28,'activeMass':4});self.assertTrue(any('不保证' in x for x in out['limitations']))
  for separator in ('。','；',';','\n','!','?','.'):
   r=self.call('record',kind='experiment',payload={'name':'Clause fixture','notes':'未测炉温'+separator+'环境温度 28 °C','structuredExperiment':self.structured()});self.assertEqual(self.call('structured_candidates',id=r['id'])['candidates'][0]['value'],28)
  for notes in ('未测环境温度 28 °C','不是环境温度 28 °C','炉内环境温度 28 °C'):
   r=self.call('record',kind='experiment',payload={'name':'Same clause rejection','notes':notes,'structuredExperiment':self.structured()});self.assertEqual(self.call('structured_candidates',id=r['id'])['candidates'],[])
 def test_demo_explicit_synthetic_and_idempotent(self):
  self.assertEqual(self.call('structured_state')['datasets'],[]);first=self.call('structured_demo');second=self.call('structured_demo');self.assertEqual(first['dataset']['id'],second['dataset']['id']);source=self.call('structured_state')['datasets'][0]['source'];self.assertIs(source['measured'],False);self.assertEqual(source['source'],'synthetic_demonstration')

if __name__=='__main__':unittest.main()
