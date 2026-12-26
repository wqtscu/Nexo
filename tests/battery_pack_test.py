import sys,json,tempfile,unittest,hashlib,csv
from pathlib import Path
import numpy as np
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from lab_store import run,Store
import battery_pack as pack
BASE=ROOT/'build/battery-tests';BASE.mkdir(parents=True,exist_ok=True)

class BatteryPackTest(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(dir=BASE);self.root=Path(self.temp.name);self.db=self.root/'store'
  self.project=self.call('record',kind='project',payload={'name':'Synthetic QA','template_id':'general','status':'running'})
 def tearDown(self):self.temp.cleanup()
 def call(self,method,**p):return run({'root':str(self.db),'method':method,'params':p})
 def data(self,name,columns,rows):
  f=self.root/name
  with f.open('w',newline='') as out:w=csv.writer(out);w.writerow(columns);w.writerows(rows)
  return f
 def analyze(self,tool,file,options):
  before=hashlib.sha256(file.read_bytes()).hexdigest()
  result=self.call('battery_run',project_id=self.project['id'],tool=tool,path=str(file),options=options)
  self.assertEqual(before,hashlib.sha256(file.read_bytes()).hexdigest());self.assertEqual(result['report']['input']['sha256'],before);self.assertFalse(result['report']['networkUsed']);self.assertTrue(Path(result['previewPath']).is_file());self.assertGreater(len(result['record']['payload']['attachment_ids']),3)
  return result
 def test_cv_branch_integrals_no_rate_no_capacity(self):
  x=np.r_[np.linspace(0,1,101),np.linspace(.99,0,100)];f=self.data('cv.csv',['V','mA'],zip(x,np.ones(len(x))))
  r=self.analyze('cv',f,{'x':'V','y':'mA','scan_rate':'10'})
  self.assertAlmostEqual(r['report']['metrics']['maximum_current_A'],.001)
  s=Store(self.db)
  asset=next(a for a in s.list(self.project['id'],'asset') if 'branch-integrals' in a['payload']['filename']);rows=list(csv.DictReader(s.path(asset['payload']['relative_path']).read_text(encoding='utf-8-sig').splitlines()));s.close()
  self.assertEqual(len(rows),2);self.assertAlmostEqual(float(rows[0]['absolute_net_charge_C']),.1,places=6)
 def test_eis_known_circuit_recovers_parameters(self):
  f=np.logspace(0,5,80);z=5+50/(1+1j*2*np.pi*f*50*1e-4);file=self.data('eis.csv',['f','re','negative_im'],zip(f,z.real,-z.imag))
  options={'x':'f','y':'re','z':'negative_im','imaginary':'−Z″','circuit':'R0-p(R1,C1)'}
  r=self.analyze('eis',file,options)
  p=r['report']['metrics']['parameters'];self.assertAlmostEqual(p['R0'],5,places=3);self.assertAlmostEqual(p['R1'],50,places=3);self.assertAlmostEqual(p['C1'],1e-4,places=7)
  self.assertIn('bounded least-squares',r['report']['method'])
  self.assertIn('modulus weighting',r['report']['method'])
  self.assertIn('拟合电路 R0-p(R1,C1)',r['record']['payload']['notes'])
  plot=self.analyze('eis',file,{**options,'circuit':'仅绘图'})
  self.assertEqual(plot['report']['metrics'],{})
  self.assertIn('未进行等效电路拟合',plot['report']['method'])
  self.assertIn('未进行等效电路拟合',plot['record']['payload']['notes'])
  self.assertNotIn('电路是用户选择的等效模型',plot['record']['payload']['notes'])
  self.assertNotIn('least-squares',plot['report']['method'])
  self.assertNotIn('modulus weighting',plot['report']['method'])
  assets=self.call('state',project_id=self.project['id'])['records']
  for result in (r,plot):
   payload=result['record']['payload']
   report_file=next(a['payload']['relative_path'] for a in assets if a['id'] in payload['attachment_ids']
                    and a['payload']['filename'].endswith(' · report.json'))
   self.assertEqual(json.loads((self.db/report_file).read_text()),payload['batteryAnalysis'])
   self.assertEqual(payload['batteryAnalysis'],result['report'])
 def test_xrd_peak_and_no_invented_wavelength(self):
  x=np.linspace(10,80,1401);y=100*np.exp(-((x-35)/.4)**2)+100*np.exp(-((x-60)/.5)**2)+x*.05
  r=self.analyze('xrd',self.data('xrd.csv',['angle','counts'],zip(x,y)),{'x':'angle','y':'counts','baseline':'AsLS','prominence':'.1'})
  self.assertEqual(r['report']['metrics']['candidate_peaks'],2)
  s=Store(self.db);a=next(a for a in s.list(self.project['id'],'asset') if 'peaks.csv' in a['payload']['filename']);rows=list(csv.DictReader(s.path(a['payload']['relative_path']).read_text(encoding='utf-8-sig').splitlines()));s.close()
  self.assertAlmostEqual(float(rows[0]['two_theta_deg']),35,places=1);self.assertEqual(rows[0]['d_Angstrom'],'')
 def test_stem_preserves_16bit_and_optional_calibration(self):
  import tifffile
  f=self.root/'stem.tif';tifffile.imwrite(f,np.arange(64*64,dtype=np.uint16).reshape(64,64))
  r=self.analyze('stem',f,{});self.assertIsNone(r['report']['metrics']['pixel_size_nm']);self.assertEqual(r['report']['metrics']['width'],64)
 def test_ebsd_ctf_and_ang_conventions(self):
  f=self.root/'a.ctf';f.write_text('Channel Text File\nPhase\tX\tY\tBC\n1\t0\t0\t100\n0\t1\t0\t0\n2\t0\t1\t200\n')
  r=self.analyze('ebsd',f,{});self.assertAlmostEqual(r['report']['metrics']['indexed_fraction'],2/3)
  a=self.root/'a.ang';a.write_text('# Synthetic ANG\n0 0 0 0 0 100 .8 0\n0 0 0 1 0 100 -1 0\n0 0 0 0 1 100 .6 1\n')
  r=self.analyze('ebsd',a,{});self.assertAlmostEqual(r['report']['metrics']['indexed_fraction'],2/3)
 def test_gcd_mass_is_explicit(self):
  f=self.data('gcd.csv',['q','v'],[(0,3),(.1,3.5),(.2,4)])
  r=self.analyze('gcd',f,{'x':'q','y':'v'});self.assertIn('mAh',r['report']['summary'][0]);self.assertNotIn('mAh/g',r['report']['summary'][0])
  r=self.analyze('gcd',f,{'x':'q','y':'v','mass':'2'});self.assertIn('mAh/g',r['report']['summary'][0])
  with self.assertRaisesRegex(ValueError,'重复'):self.analyze('gcd',f,{'x':'q','y':'v','mass':'2','capacity_unit':'mAh/g'})
 def test_failed_analysis_rolls_back_records_and_rejects_missing(self):
  f=self.data('bad.csv',['x','y'],[(1,2),(2,''),(3,4)])
  before=self.call('state',project_id=self.project['id'])
  with self.assertRaisesRegex(ValueError,'缺失'):self.call('battery_run',project_id=self.project['id'],tool='cv',path=str(f),options={'x':'x','y':'y'})
  self.assertEqual(before,self.call('state',project_id=self.project['id']))
  with self.assertRaisesRegex(ValueError,'未知工具参数'):self.call('battery_run',project_id=self.project['id'],tool='cv',path=str(f),options={'code':'anything'})
 def test_profiles_disable_and_conflict(self):
  p=self.project['id'];profile={'direction':'cathode','role':'student','enabled':False}
  self.call('battery_profile',project_id=p,expected_revision=1,profile=profile)
  with self.assertRaisesRegex(ValueError,'版本冲突'):self.call('battery_profile',project_id=p,expected_revision=1,profile=profile)
  f=self.data('cv.csv',['x','y'],[(0,1),(1,2),(2,3)])
  with self.assertRaisesRegex(ValueError,'启用'):self.call('battery_run',project_id=p,tool='cv',path=str(f),options={})
 def test_source_record_revision_and_result_independence(self):
  p=self.project['id'];r=self.call('record',project_id=p,kind='experiment',payload={'name':'Source','notes':'Measured at 20 C','status':'complete'})
  f=self.data('cv.csv',['x','y'],[(0,1),(1,2),(2,3)])
  with self.assertRaisesRegex(ValueError,'已改变'):self.call('battery_run',project_id=p,tool='cv',path=str(f),options={'x':'x','y':'y'},record_id=r['id'],record_revision=2)
  result=self.call('battery_run',project_id=p,tool='cv',path=str(f),options={'x':'x','y':'y'},record_id=r['id'],record_revision=1)
  self.assertEqual(result['record']['payload']['batterySourceRecord']['revision'],1)
  self.assertNotEqual(result['record']['id'],r['id']);self.assertEqual(self.call('history',project_id=p,id=r['id'])['revisions'][-1]['payload']['notes'],'Measured at 20 C')
 def test_headerless_preview_and_refuse_duplicate_xrd(self):
  f=self.root/'curve.xy';f.write_text('10 100\n20 200\n30 100\n')
  r=self.call('battery_preview',tool='xrd',path=str(f));self.assertEqual(r['columns'],['列 1','列 2']);self.assertEqual(r['rows'],3)
  f=self.data('dup.csv',['x','y'],[(10,1)]*20)
  with self.assertRaisesRegex(ValueError,'严格递增'):self.analyze('xrd',f,{'x':'x','y':'y'})

if __name__=='__main__':unittest.main()
