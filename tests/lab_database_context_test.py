import hashlib,json,sys,tempfile,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from lab_store import run
class DatabaseContextTests(unittest.TestCase):
 def setUp(self):
  build=ROOT/'build/database-context-tests';build.mkdir(parents=True,exist_ok=True)
  self.temp=tempfile.TemporaryDirectory(dir=build);self.root=Path(self.temp.name);self.project=self.call('record',kind='project',payload={'name':'Synthetic project'})['id']
 def tearDown(self):self.temp.cleanup()
 def call(self,method,**p):
  p.setdefault('project_id',getattr(self,'project',None));return run({'root':str(self.root/'lab'),'method':method,'params':p})
 def record(self,name='R',**extra):return self.call('record',kind='experiment',payload={'name':name,'status':'planned','entryType':'protocol','notes':'Device fault retained, no automatic exclusion','structuredExperiment':{'schemaVersion':1,'domain':'battery','role':'researcher','fields':{'activeMass':None},'steps':[{'id':'s','type':'heat','values':{'temperature':80},'observation':'Plan only'}]},**extra})
 def data(self):
  file=self.root/'source.csv';file.write_text('样品,stress_MPa,原因\nA,10,"正常,备注"\nA,11,\nA,12,\nB,20,\nB,21,\nB,22,\nC,,缺失\nD,999,设备故障\n');return self.call('structured_import',path=str(file))['dataset']
 def setlinks(self,d,ids):
  state=next(x for x in self.call('structured_state')['datasets'] if x['id']==d['id']);return self.call('structured_set_links',dataset_id=d['id'],record_ids=ids,expected_links_fingerprint=state['linksFingerprint'])
 def test_context_preserves_missing_anomaly_plan_units_and_reference_purpose(self):
  d=self.data();r=self.record(researchLinks=[{'kind':'literature','documentId':'synthetic-ref','purpose':'method','page':2,'excerpt':'External result 500 MPa'}]);self.setlinks(d,[r['id']]);before=self.call('state');context=self.call('structured_context',dataset_id=d['id'],record_ids=[r['id']]);self.assertEqual(before,self.call('state'));record=context['records'][0];self.assertEqual(record['status'],'planned');self.assertEqual(record['entryType'],'protocol');self.assertIsNone(record['structuredExperiment']['fields']['activeMass']);self.assertEqual(record['structuredSchema']['fields'][2]['unit'],'mg');self.assertEqual(record['literatureLinks'][0]['sourceType'],'external_literature');self.assertEqual(record['literatureLinks'][0]['purpose'],'method');self.assertEqual(context['dataset']['rows'],8);self.assertEqual(context['dataset']['preview'][0]['原因'],'正常,备注')
  report=self.call('structured_analyze',dataset_id=d['id']);stress=next(f for f in report['summary'] if f['field']=='stress_MPa');self.assertEqual(stress['n'],7);self.assertEqual(stress['missing'],1);self.assertEqual(stress['max'],999,'Device-fault flag is preserved, never silently excluded');self.assertEqual(context,self.call('structured_context',dataset_id=d['id'],record_ids=[r['id']]))
 def test_capture_observations_reach_dataset_chat_without_a_form(self):
  dataset=self.data()
  capture='After cooling the resistance was 0 Ω.'
  record=self.call('record',kind='experiment',payload={'name':'Observation','entryType':'entry','notes':'Original protocol note','captureText':capture})
  self.setlinks(dataset,[record['id']])
  def snapshot():
   return self.call('structured_context',dataset_id=dataset['id'],record_ids=[record['id']])['records'][0]
  self.assertEqual(snapshot()['notes'],'Original protocol note\n\n'+capture)
  summary={'summary':'Resistance was zero after cooling.','textHash':hashlib.sha256(capture.encode()).hexdigest(),'imageIds':[]}
  record=self.call('notebook_capture_result',id=record['id'],expected_revision=record['revision'],analysis=summary)
  self.assertEqual(snapshot()['captureAnalysis']['summary'],summary['summary'])
  self.call('record',kind='experiment',id=record['id'],expected_revision=record['revision'],payload={**record['payload'],'captureText':'Corrected to 2 Ω.'})
  self.assertIn('Corrected to 2 Ω.',snapshot()['notes'])
  self.assertNotIn('captureAnalysis',snapshot())
 def test_explicit_milligram_headers_survive_import_and_context(self):
  from lab_parsers import parse
  file=self.root/'corrosion.csv';file.write_text('sample,mass_loss_mg,mass_loss(mg),mass_loss_g,mass_loss(g),mass_loss,masslossmg\nA,0,1.25,0.002,0.003,4,5\nB,,2.5,0.004,0.006,,6\n')
  expected={'mass_loss_mg':'mg','mass_loss(mg)':'mg','mass_loss_g':'g','mass_loss(g)':'g'}
  parsed=parse(file);self.assertEqual(parsed['units'],expected);self.assertEqual(parsed['rows'][0]['mass_loss_mg'],'0');self.assertEqual(parsed['rows'][1]['mass_loss_mg'],'')
  d=self.call('structured_import',path=str(file))['dataset'];snapshot=self.call('structured_context',dataset_id=d['id'])
  self.assertEqual(snapshot['dataset']['units'],expected);self.assertEqual(snapshot['dataset']['sha256'],hashlib.sha256(file.read_bytes()).hexdigest());self.assertIn('mass_loss',snapshot['dataset']['fields']);self.assertIn('masslossmg',snapshot['dataset']['fields'])
 def test_links_atomic_reversible_and_legacy_filter(self):
  d=self.data();a=self.record('A');b=self.record('B');state=self.setlinks(d,[a['id'],b['id']]);before=self.call('state');other=self.call('record',project_id=None,kind='project',payload={'name':'Other'})['id'];foreign=self.call('record',project_id=other,kind='experiment',payload={'name':'Foreign'})
  with self.assertRaises(ValueError):self.call('structured_set_links',dataset_id=d['id'],record_ids=[a['id'],foreign['id']],expected_links_fingerprint=state['linksFingerprint'])
  self.assertEqual(len(next(x for x in self.call('structured_state')['datasets'] if x['id']==d['id'])['linkedRecords']),2)
  self.setlinks(d,[b['id']]);self.assertEqual(self.call('notebook_files',record_ids=[a['id']])['files'],[]);self.assertEqual(len(self.call('notebook_canvas_files',dataset_ids=[d['id']])['files'][0]['links']),1);self.assertTrue(any(r['kind']=='record_file' and r['state']=='rejected' for r in self.call('state')['records']))
  self.setlinks(d,[a['id'],b['id']]);self.assertEqual(len(self.call('notebook_files',record_ids=[a['id']])['files']),1);self.assertEqual(self.call('history',id=a['id'])['revisions'][0]['revision'],1)
 def test_fingerprint_changes_on_selected_record_and_unlink_not_unselected_new_record(self):
  d=self.data();r=self.record();self.setlinks(d,[r['id']]);p={'dataset_id':d['id'],'record_ids':[r['id']]};snapshot=self.call('structured_context',**p);self.record('Unselected');self.assertEqual(snapshot['fingerprint'],self.call('structured_context',**p)['fingerprint'])
  self.call('record',kind='experiment',id=r['id'],expected_revision=r['revision'],payload={**r['payload'],'notes':'Updated'});self.assertNotEqual(snapshot['fingerprint'],self.call('structured_context',**p)['fingerprint']);self.setlinks(d,[])
  with self.assertRaises(ValueError):self.call('structured_context',**p)
 def test_selected_report_hash_and_cross_project_checks(self):
  d=self.data();a=self.call('structured_analyze',dataset_id=d['id']);snapshot=self.call('structured_context',dataset_id=d['id'],analysis_ids=[a['analysisId']]);self.assertEqual(snapshot['analyses'][0]['sourceSHA256'],snapshot['dataset']['sha256']);self.assertEqual(snapshot['records'],[])
  r=next(r for r in self.call('state')['records'] if r['id']==a['analysisId']);file=self.root/'lab'/r['payload']['report_path'];file.chmod(0o600);file.write_text('{}')
  with self.assertRaisesRegex(ValueError,'校验失败'):self.call('structured_context',dataset_id=d['id'],analysis_ids=[a['analysisId']])
if __name__=='__main__':unittest.main()
