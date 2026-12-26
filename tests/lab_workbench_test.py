import csv,json,sys,tempfile,unittest,hashlib,base64
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from lab_store import run,Store

class LabTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(dir=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version']));self.root=Path(self.temp.name);self.project=self.call('record',kind='project',payload={'name':'Test materials'})['id']
 def tearDown(self):self.temp.cleanup()
 def call(self,method,**params):
  if hasattr(self,'project'):params.setdefault('project_id',self.project)
  return run({'root':str(self.root/'lab'),'method':method,'params':params})
 def sample(self,name,**extra):return self.call('record',kind='sample',payload={'name':name,**extra})
 def file(self,body):
  p=self.root/'instrument.csv';p.write_text(body);return self.call('import',path=str(p))['dataset']
 def pair(self,d,s,group):return self.call('associate',dataset_id=d['id'],sample_id=s['id'],group=group,confirmed=True)
 def test_real_public_source_pairing_is_not_automatic(self):
  src=ROOT/'resources/samples/binder_cycling.csv';before=hashlib.sha256(src.read_bytes()).hexdigest();d=self.call('import',path=str(src))['dataset'];s=self.sample('CPC')
  proposed=self.call('propose',dataset_id=d['id']);self.assertEqual(proposed['suggestions'][0]['candidates'][0]['sample_id'],s['id']);self.assertFalse(proposed['suggestions'][0]['automatic_confirmation']);self.assertFalse([r for r in self.call('state')['records'] if r['kind']=='association'])
  with self.assertRaisesRegex(ValueError,'明确确认'):self.call('associate',dataset_id=d['id'],sample_id=s['id'],group='CPC')
  a=self.pair(d,s,'CPC');analysis=self.call('analyze',recipe={'association_ids':[a['id']],'x':'cycle_index','y':'discharge_capacity_mAh_g'})
  result=analysis['payload']['result'];self.assertEqual(result['point_count'],500);self.assertEqual(result['batch_summary'][0]['independent_n'],0);self.assertIsNone(result['batch_summary'][0]['sd']);self.assertEqual(before,hashlib.sha256(src.read_bytes()).hexdigest())
  self.assertTrue(self.call('recompute',id=analysis['id'])['matches'])
 def test_repeated_measurements_do_not_inflate_independent_n(self):
  d=self.file('sample_id,cycle_index,capacity_mAh\nA,1,10\nA,2,8\nAr,1,14\nAr,2,12\nB,1,18\nB,2,14\n')
  samples=[self.sample('A',batch='b1',replicate_kind='independent',experimental_unit_id='unitA'),self.sample('Ar',batch='b1',replicate_kind='repeated',experimental_unit_id='unitA'),self.sample('B',batch='b1',replicate_kind='independent',experimental_unit_id='unitB')]
  a=[self.pair(d,s,s['payload']['name'])['id'] for s in samples];recipe={'association_ids':a,'x':'cycle_index','y':'capacity_mAh'}
  with self.assertRaisesRegex(ValueError,'多次测量'):self.call('analyze',recipe=recipe)
  r=self.call('analyze',recipe={**recipe,'technical_reducer':'mean'})['payload']['result'];b=r['batch_summary'][0];self.assertEqual(b['independent_n'],2);self.assertEqual(b['mean'],12);self.assertAlmostEqual(b['sd'],2**1.5);self.assertEqual(b['sem'],2)
 def test_conflict_cross_project_and_history(self):
  s=self.sample('A');u=self.call('record',kind='sample',id=s['id'],expected_revision=1,payload={'name':'A','status':'failed'})
  self.assertEqual(u['revision'],2);self.assertEqual(len(self.call('history',id=s['id'])['revisions']),2)
  with self.assertRaisesRegex(ValueError,'版本冲突'):self.call('record',kind='sample',id=s['id'],expected_revision=1,payload={'name':'A'})
  other=self.call('record',project_id=None,kind='project',payload={'name':'Other'})
  with self.assertRaises(ValueError):self.call('history',project_id=other['id'],id=s['id'])
 def test_wrong_pair_and_raw_tamper(self):
  d=self.file('sample_id,cycle_index,value\nA,1,3\n');s=self.sample('A');t=self.sample('Other');a=self.pair(d,s,'A')
  with self.assertRaisesRegex(ValueError,'已有确认'):self.pair(d,t,'A')
  with self.assertRaisesRegex(ValueError,'分组不存在'):self.pair(d,s,'Z')
  state=self.call('state');asset=next(r for r in state['records'] if r['kind']=='asset');p=self.root/'lab'/asset['payload']['relative_path'];p.chmod(0o600);p.write_text('changed')
  with self.assertRaisesRegex(ValueError,'校验失败'):self.call('analyze',recipe={'association_ids':[a['id']],'x':'cycle_index','y':'value'})
 def test_missing_not_zero_and_no_interpolation(self):
  d=self.file('sample_id,cycle_index,value\nA,1,\nA,2,8\n');s=self.sample('A');a=self.pair(d,s,'A');recipe={'association_ids':[a['id']],'x':'cycle_index','y':'value'}
  with self.assertRaisesRegex(ValueError,'缺失'):self.call('analyze',recipe=recipe)
  result=self.call('analyze',recipe={**recipe,'missing':'omit'})['payload']['result'];self.assertEqual(result['quality'][0]['missing_rows'],1)
  with self.assertRaisesRegex(ValueError,'缺少指定'):self.call('analyze',recipe={**recipe,'missing':'omit','at_x':1.5})
 def test_mobile_idempotence_conflict_and_review(self):
  e={'id':'event1','kind':'sample','record_id':'sample-mobile','base_revision':0,'payload':{'name':'From phone','replicate_kind':'unknown'},'attachments':[]}
  b={'format':'voltfigure.capture','schema':1,'project_id':self.project,'events':[e],'attachments':[]};p=self.root/'phone.vflab';p.write_text(json.dumps(b))
  first=self.call('exchange_import',path=str(p));self.assertEqual(first['requires_review'],0);self.assertEqual(self.call('exchange_import',path=str(p))['duplicates'],1)
  self.assertEqual(len([r for r in self.call('state')['records'] if r['kind']=='sample']),1)
  s=first['applied'][0];self.assertEqual(s['payload']['name'],'From phone');self.assertEqual(s['state'],'confirmed')
  e['payload']['name']='different';p.write_text(json.dumps(b))
  with self.assertRaisesRegex(ValueError,'事件 ID 内容冲突'):self.call('exchange_import',path=str(p))
 def test_ai_cannot_confirm_and_untrusted_bundle(self):
  with self.assertRaisesRegex(ValueError,'只能提交草稿'):self.call('record',kind='sample',payload={'name':'AI'},origin='ai',state='confirmed')
  p=self.root/'bad.vflab';p.write_text(json.dumps({'format':'voltfigure.capture','schema':1,'project_id':self.project,'events':[],'attachments':[{'id':'x','filename':'../../bad.exe','base64':'','sha256':''}]}))
  with self.assertRaisesRegex(ValueError,'只接受'):self.call('exchange_import',path=str(p))
 def test_recompute_uses_historical_sample_and_pairing(self):
  d=self.file('sample_id,cycle_index,value\nA,1,1\nA,2,2\n');s=self.sample('A',batch='one',replicate_kind='independent',experimental_unit_id='A');a=self.pair(d,s,'A');r=self.call('analyze',recipe={'association_ids':[a['id']],'x':'cycle_index','y':'value'})
  self.call('record',kind='sample',id=s['id'],expected_revision=1,payload={'name':'A changed','batch':'two'})
  self.call('review',id=a['id'],expected_revision=1,state='rejected')
  rr=self.call('recompute',id=r['id']);self.assertTrue(rr['matches']);self.assertEqual(rr['analysis']['payload']['result']['observations'][0]['sample'],'A')

 def test_sample_cycles_and_reconfirm_conflict(self):
  a=self.sample('A');b=self.sample('B',parents=[a['id']])
  with self.assertRaisesRegex(ValueError,'循环'):self.call('record',kind='sample',id=a['id'],expected_revision=1,payload={'name':'A','parents':[b['id']]})
  d=self.file('sample_id,cycle_index,value\nA,1,3\n');old=self.pair(d,a,'A');self.call('review',id=old['id'],state='rejected',expected_revision=1);self.pair(d,b,'A')
  with self.assertRaisesRegex(ValueError,'已有确认'):self.call('review',id=old['id'],state='confirmed',expected_revision=2)
 def test_xlsx_sheet_range_and_units(self):
  import openpyxl
  book=openpyxl.Workbook();book.active.title='Readme';book.active.append(['Explanation']);ws=book.create_sheet('Cycles');ws.append(['Instrument example']);ws.append(['sample_id','cycle_index','capacity_mAh']);ws.append(['A',1,12]);ws.append(['A',2,None]);f=self.root/'instrument.xlsx';book.save(f);book.close()
  preview=self.call('preview',path=str(f),sheet='Cycles');self.assertEqual(preview['sheet'],'Cycles')
  d=self.call('import',path=str(f),options={'sheet':'Cycles','header_row':2,'cell_range':'A2:C4'})['dataset'];self.assertEqual(d['payload']['units']['capacity_mAh'],'mAh');self.assertEqual(d['payload']['rows'],2);self.assertNotIn('active_mass_g',d['payload'])
  with self.assertRaisesRegex(ValueError,'范围'):self.call('import',path=str(f),options={'sheet':'Cycles','cell_range':'A2:C9999'})
 def test_failed_import_has_no_accepted_dataset(self):
  f=self.root/'bad.txt';f.write_text('unparseable instrument binary lookalike')
  with self.assertRaises(ValueError):self.call('import',path=str(f))
  self.assertEqual(self.call('state')['records'][0]['kind'],'project');self.assertFalse((self.root/'lab/blobs').exists())
 def test_portable_replay_and_derived_tamper(self):
  import subprocess
  d=self.file('sample_id,cycle_index,value\nA,1,3\nA,2,7\n');a=self.pair(d,self.sample('A'),'A');r=self.call('analyze',recipe={'association_ids':[a['id']],'x':'cycle_index','y':'value'})
  target=self.root/'export';self.call('export_analysis',id=r['id'],target=str(target));process=subprocess.run([sys.executable,str(target/'code/lab_replay.py')],capture_output=True,text=True);self.assertEqual(process.returncode,0,process.stderr);self.assertTrue(json.loads(process.stdout)['matches'])
  file=self.root/'lab'/r['payload']['plot_data_path'];file.write_text('tampered')
  with self.assertRaisesRegex(ValueError,'缓存校验'):self.call('recompute',id=r['id'])
 def test_two_technical_files_have_separate_plot_series(self):
  sample=self.sample('A',replicate_kind='independent',experimental_unit_id='A');d=self.file('sample_id,cycle_index,value\nA,1,3\nA,2,7\n');a=self.pair(d,sample,'A');d2=self.file('sample_id,cycle_index,value\nA,1,4\nA,2,8\n');b=self.pair(d2,sample,'A');r=self.call('analyze',recipe={'association_ids':[a['id'],b['id']],'x':'cycle_index','y':'value','technical_reducer':'mean'})
  with (self.root/'lab'/r['payload']['plot_data_path']).open() as f:rows=list(csv.DictReader(f))
  self.assertEqual(len({x['series'] for x in rows}),2);self.assertEqual(r['payload']['result']['batch_summary'][0]['independent_n'],1)
 def test_mobile_conflict_preserves_record(self):
  sample=self.sample('A');e={'id':'stale','kind':'sample','record_id':sample['id'],'base_revision':0,'payload':{'name':'Phone name'},'attachments':[]};p=self.root/'phone.vflab';p.write_text(json.dumps({'format':'voltfigure.capture','schema':1,'project_id':self.project,'events':[e],'attachments':[]}));r=self.call('exchange_import',path=str(p));self.assertTrue(r['imported'][0]['payload']['conflict'])
  with self.assertRaisesRegex(ValueError,'版本冲突'):self.call('capture_apply',id=r['imported'][0]['id'],confirmed=True)
  self.assertEqual(self.call('history',id=sample['id'])['revisions'][-1]['payload']['name'],'A')

if __name__=='__main__':unittest.main()
