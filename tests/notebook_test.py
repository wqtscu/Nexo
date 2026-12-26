import sys,json,unittest,tempfile,hashlib,base64
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from lab_store import run as dispatch
ROOT=Path(__file__).resolve().parents[1]
class NotebookTest(unittest.TestCase):
 def setUp(self):
  build=ROOT/'build/notebook-tests';build.mkdir(parents=True,exist_ok=True)
  self.temp=tempfile.TemporaryDirectory(dir=build);self.root=Path(self.temp.name)
  self.project=self.call('record',kind='project',payload={'name':'研究项目','template_id':'thermal','defaults':{'furnace_brand':'品牌甲'}})['id']
 def test_citation_creates_its_database_and_record_atomically(self):
  request='188f50d7-1580-45b3-aee4-dab6bbf0dcdb'
  args={'requestID':request,'newProjectName':'New citation database','payload':{'name':'','researchLinks':[{'kind':'literature','id':'citation:sample'}]}}
  with self.assertRaises(ValueError):self.call('notebook_create_evidence_record',**args)
  self.assertEqual(len(self.call('state')['projects']),1)
  args['payload']['name']='Observation'
  saved=self.call('notebook_create_evidence_record',**args)
  self.assertEqual(self.call('notebook_create_evidence_record',**args),saved)
  self.assertEqual(len(self.call('state')['projects']),2)
  args['newProjectName']='Different destination'
  with self.assertRaises(ValueError):self.call('notebook_create_evidence_record',**args)
 def tearDown(self):self.temp.cleanup()
 def call(self,method,**params):return dispatch({'root':str(self.root),'method':method,'params':params})
 def record(self,name='记录'):return self.call('record',kind='operation',project_id=self.project,payload={'name':name,'notes':'使用二号炉，温度 800 摄氏度，保温 2 小时。'})
 def bundle(self,events,attachments=[]):
  file=self.root/'mobile.vflab';file.write_text(json.dumps({'format':'voltfigure.capture','schema':1,'project_id':self.project,'events':events,'attachments':attachments}));return self.call('exchange_import',project_id=self.project,path=str(file))
 def event(self,id,payload,recorded='2026-10-20T07:00:00+08:00'):return {'id':id,'record_id':id,'kind':'operation','base_revision':0,'recorded_at':recorded,'payload':payload,'attachments':[]}
 def test_auto_sync_dedup_order_and_no_approval(self):
  a=self.event('first',{'name':'较晚记录'},'2026-10-21T07:00:00+08:00');b=self.event('second',{'name':'较早记录'})
  result=self.bundle([a,b]);self.assertEqual(result['requires_review'],0);self.assertEqual(result['synced'],2)
  self.assertEqual(self.bundle([a,b])['duplicates'],2)
  state=self.call('state',project_id=self.project);operations=[r for r in state['records'] if r['kind']=='operation'];self.assertEqual(len(operations),2);self.assertEqual({r['state'] for r in operations},{'confirmed'});self.assertEqual(operations[1]['payload']['recorded_at'],b['recorded_at'])
 def test_conflict_preserves_original(self):
  e=self.event('first',{'name':'原始'});self.bundle([e]);new={**e,'id':'changed','payload':{'name':'冲突'}};r=self.bundle([new]);self.assertEqual(r['requires_review'],1);self.assertEqual(r['synced'],0)
  self.assertEqual(next(r for r in self.call('state',project_id=self.project)['records'] if r['id']=='first')['payload']['name'],'原始')
 def test_multi_audio_and_supplement_same_record(self):
  files=[];e=self.event('audio-record',{'name':'多段录音','notes':'原始操作'})
  for i in range(2):
   raw=b'fixture audio'+str(i).encode();files.append({'id':str(i),'filename':f'audio-{i}.wav','base64':base64.b64encode(raw).decode(),'sha256':hashlib.sha256(raw).hexdigest()})
  e['attachments']=['0','1'];self.bundle([e],files)
  self.bundle([self.event('supplement',{'name':'补充','supplement_to':'audio-record','notes':'湿度未测量'})])
  records=[r for r in self.call('state',project_id=self.project)['records'] if r['kind']=='operation'];self.assertEqual(len(records),1);self.assertEqual(len(records[0]['payload']['attachment_ids']),2);self.assertIn('湿度未测量',records[0]['payload']['notes']);self.assertEqual(records[0]['revision'],2)
 def test_record_import_and_replay_preserves_sources(self):
  r=self.record();file=self.root/'test.csv';raw=b'time,voltage\n0,3\n1,4\n';file.write_bytes(raw)
  a=self.call('notebook_import',project_id=self.project,record_id=r['id'],path=str(file),description='测试一')
  b=self.call('notebook_import',project_id=self.project,record_id=r['id'],path=str(file),description='首次充放电')
  self.assertEqual(a['link']['id'],b['link']['id']);self.assertEqual(b['link']['revision'],2)
  recipe={'record_link_ids':[a['link']['id']],'x':'time','y':'voltage'}
  analyzed=self.call('analyze',project_id=self.project,recipe=recipe);self.assertEqual(analyzed['payload']['result']['point_count'],2);self.assertEqual(analyzed['payload']['result']['batch_summary'][0]['independent_n'],0)
  self.call('notebook_link',project_id=self.project,record_id=r['id'],dataset_id=a['dataset']['id'],description='改说明')
  for i in range(5):r=self.call('record',kind=r['kind'],project_id=self.project,id=r['id'],expected_revision=r['revision'],payload={**r['payload'],'notes':'补充说明 '+str(i)})
  self.assertEqual(len(self.call('history',project_id=self.project,id=r['id'])['revisions']),3)
  self.assertTrue(self.call('recompute',project_id=self.project,id=analyzed['id'])['matches']);self.assertEqual(file.read_bytes(),raw)
  export=self.call('export_analysis',project_id=self.project,id=analyzed['id'],target=str(self.root/'export'))
  import subprocess
  result=subprocess.run([sys.executable,str(Path(export['path'])/'code/lab_replay.py')],capture_output=True,text=True);self.assertEqual(result.returncode,0,result.stderr)
 def test_defaults_frozen_and_extraction_evidence(self):
  r=self.record();c=self.call('notebook_context',project_id=self.project,id=r['id'])
  p=self.call('state')['projects'][0];self.call('record',kind='project',id=self.project,project_id=self.project,expected_revision=p['revision'],payload={**p['payload'],'defaults':{'furnace_brand':'品牌乙'}})
  self.assertEqual(c['template']['defaults']['furnace_brand'],'品牌甲')
  extracted=self.call('notebook_extract',project_id=self.project,id=r['id'],fingerprint=c['fingerprint'],fields=[{'key':'temperature','value':'800','unit':'摄氏度','quote':'温度 800 摄氏度'}])
  self.assertEqual(extracted['state'],'draft');self.assertEqual(extracted['payload']['inherited'][0]['value'],'品牌甲');self.assertIn('humidity',[f['key'] for f in extracted['payload']['missing']])
  with self.assertRaisesRegex(ValueError,'原话'):self.call('notebook_extract',project_id=self.project,id=r['id'],fingerprint=c['fingerprint'],fields=[{'key':'humidity','value':'50','unit':'%','quote':'湿度 50%'}])
 def test_asr_uncertain_gas_and_absent_humidity_remain_missing(self):
  r=self.call('record',kind='operation',project_id=self.project,payload={'name':'转写验证','notes':'处理气氛亚气，湿度未测量。'})
  c=self.call('notebook_context',project_id=self.project,id=r['id'])
  e=self.call('notebook_extract',project_id=self.project,id=r['id'],fingerprint=c['fingerprint'],fields=[{'key':'atmosphere','value':'亚气','unit':'','quote':'处理气氛亚气'},{'key':'humidity','value':'未测量','unit':'','quote':'湿度未测量'}])
  self.assertEqual(e['payload']['fields'][0]['status'],'needs_review');self.assertTrue(any(x['key']=='atmosphere' for x in e['payload']['missing']));self.assertFalse(any(x['key']=='humidity' for x in e['payload']['fields']))
 def test_project_isolation(self):
  r=self.record();other=self.call('record',kind='project',payload={'name':'另一研究'})
  with self.assertRaises(ValueError):self.call('notebook_context',project_id=other['id'],id=r['id'])
if __name__=='__main__':unittest.main()
