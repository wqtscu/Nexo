import json,sys,tempfile,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from lab_store import run
class WorkflowTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version']));self.root=Path(self.tmp.name);self.project=self.call('record',kind='project',payload={'name':'Project'})['id'];self.experiment=self.call('record',kind='experiment',payload={'name':'E','status':'running'})['id'];self.sample=self.call('record',kind='sample',payload={'name':'S','replicate_kind':'unknown'})['id'];self.task=self.call('record',kind='test',payload={'name':'T','experiment_id':self.experiment,'samples':[self.sample]})['id']
 def tearDown(self):self.tmp.cleanup()
 def call(self,method,**p):
  if hasattr(self,'project'):p.setdefault('project_id',self.project)
  return run({'root':str(self.root/'lab'),'method':method,'params':p})
 def request(self):return self.call('record',kind='record_request',origin='ai',state='draft',payload={'name':'Check humidity','field':'lab humidity','unit':'%RH','reason':'User flagged moisture exposure; missing record is not evidence of cause','evidence_ids':[self.task],'timing':'next_run','test_id':self.task})
 def test_only_confirmed_requests_are_mobile_tasks(self):
  q=self.request();card=self.call('exchange_export');self.assertEqual(card['requests'],[]);self.assertEqual(card['tests'][0]['id'],self.task);self.assertEqual(card['experiments'][0]['id'],self.experiment)
  q=self.call('review',id=q['id'],state='confirmed',expected_revision=1);self.assertEqual(self.call('exchange_export')['requests'][0]['id'],q['id'])
 def test_unknown_does_not_create_measurement_and_records_revision(self):
  q=self.request();q=self.call('review',id=q['id'],state='confirmed',expected_revision=1)
  answer=self.call('request_complete',id=q['id'],expected_revision=q['revision'],confirmed=True,source='not_recorded')
  self.assertEqual(answer['request']['payload']['status'],'not_recorded');self.assertEqual(answer['record']['payload']['parameters'],[]);self.assertEqual(answer['record']['payload']['test_id'],self.task)
  self.assertEqual(len(self.call('history',id=q['id'])['revisions']),3);self.assertEqual(self.call('exchange_export')['requests'],[])
 def test_draft_and_stale_responses_rejected(self):
  q=self.request()
  with self.assertRaises(ValueError):self.call('request_complete',id=q['id'],expected_revision=1,confirmed=True,value='40',source='measured')
  self.call('review',id=q['id'],expected_revision=1,state='confirmed')
  with self.assertRaises(ValueError):self.call('request_complete',id=q['id'],expected_revision=1,confirmed=True,value='40',source='measured')
 def test_foreign_evidence_and_task_sample_rejected(self):
  other=self.call('record',kind='project',project_id=None,payload={'name':'Other'})
  with self.assertRaises(ValueError):self.call('record',kind='record_request',payload={'name':'bad','field':'x','reason':'test','evidence_ids':[other['id']]})
  with self.assertRaises(ValueError):self.call('record',kind='operation',payload={'name':'bad','experiment_id':other['id']})
  file=self.root/'x.csv';file.write_text('sample_id,x,y\nS,1,2\n');d=self.call('import',path=str(file))['dataset'];s=self.call('record',kind='sample',payload={'name':'Other sample'})
  with self.assertRaisesRegex(ValueError,'不属于'):self.call('associate',dataset_id=d['id'],sample_id=s['id'],test_id=self.task,group='S',confirmed=True)
 def test_mobile_response_syncs_without_second_confirmation(self):
  q=self.request();q=self.call('review',id=q['id'],state='confirmed',expected_revision=1);card=self.call('exchange_export');card['events']=[{'id':'mobile-1','record_id':'mobile-r1','base_revision':0,'kind':'response','recorded_at':'2026-11-01T00:00:00Z','payload':{'request_id':q['id'],'request_revision':2,'source':'instrument_record','value':'45'},'attachments':[]}];file=self.root/'phone.vflab';file.write_text(json.dumps(card));capture=self.call('exchange_import',path=str(file))['imported'][0];self.assertEqual(self.call('exchange_export')['requests'],[])
 def test_phone_record_time_survives_review_without_becoming_experiment_time(self):
  card=self.call('exchange_export');card['events']=[{'id':'time-e','record_id':'time-r','kind':'operation','base_revision':0,'recorded_at':'2026-10-30T09:23:45+08:00','payload':{'name':'Delayed sync','experiment_id':self.experiment,'inputs':[],'outputs':[]},'attachments':[]}]
  file=self.root/'phone-time.vflab';file.write_text(json.dumps(card));result=self.call('exchange_import',path=str(file));capture=result['imported'][0];r=result['applied'][0]
  self.assertEqual(r['payload']['recorded_at'],'2026-10-30T09:23:45+08:00');self.assertNotIn('occurred_at',r['payload']);self.assertEqual(r['payload']['capture_source'],capture['id'])
  card['events'][0]['id']='bad-time';card['events'][0]['recorded_at']='not a time';file.write_text(json.dumps(card))
  with self.assertRaisesRegex(ValueError,'记录时间'):self.call('exchange_import',path=str(file))
if __name__=='__main__':unittest.main()
