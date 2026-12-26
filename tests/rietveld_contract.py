"""Validation boundaries. Run: work/.venv/bin/python tests/rietveld_contract.py"""
import json,os,pathlib,signal,subprocess,sys,tempfile,time,unittest
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import rietveld_engine as r
class Contract(unittest.TestCase):
 def test_missing_structure(self):
  with self.assertRaisesRegex(ValueError,'CIF'):r.validate_request({'axis':'two_theta_deg','data_file':'x','instrument_file':'x'})
 def test_missing_instrument(self):
  with self.assertRaisesRegex(ValueError,'仪器'):r.validate_request({'axis':'two_theta_deg','data_file':'x','cif_files':['x']})
 def test_unverified_axis(self):
  with self.assertRaisesRegex(ValueError,'axis'):r.validate_request({})
 def test_no_arbitrary_parameters(self):
  with self.assertRaises(ValueError):r.validate_options({'script':'print(1)'})
 def test_cycles_bounded(self):
  for v in (0,21,True,'8',float('nan')):
   with self.assertRaises(ValueError):r.validate_options({'max_cycles':v})
 def test_range_requires_finite_increasing_angles(self):
  for v in ([10,9],[0,90],[1,180],[1,float('nan')],[True,5]):
   with self.assertRaises(ValueError):r.validate_options({'range':v})
 def test_safe_defaults(self):
  o=r.validate_options();self.assertTrue(o['refine_cell']);self.assertFalse(o['refine_positions']);self.assertFalse(o['refine_profile']);self.assertFalse(o['refine_sample_shift'])
 def test_reject_pickle(self):
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t);[(p/f).write_text('test') for f in ['data.gpx','a.cif','a.prm']]
   with self.assertRaisesRegex(ValueError,'GPX'):r.validate_request({'axis':'two_theta_deg','data_file':str(p/'data.gpx'),'cif_files':[str(p/'a.cif')],'instrument_file':str(p/'a.prm')})
 def test_unknown_request_keys(self):
  with self.assertRaisesRegex(ValueError,'未知'):r.validate_request({'python':'exec()'})
 def test_instrument_correction_code_rejected(self):
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t)/'evil.instprm';p.write_text('#GSAS-II instrument parameters\nType:PXC\nCorrectionCode:print(123)\n')
   with self.assertRaisesRegex(ValueError,'代码字段'):r._check_instrument(p)
 def test_instrument_expression_rejected(self):
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t)/'evil.instprm';p.write_text('#GSAS-II instrument parameters\nType:PXC\nLam:__import__("os")\n')
   with self.assertRaisesRegex(ValueError,'有限数值'):r._check_instrument(p)
 def test_cif_transform_rejected(self):
  sys.path.insert(0,str(ROOT/'work/rietveld15/deps'))
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t);src=ROOT/'resources/materials15/rietveld/refinement/PbSO4-Wyckoff.cif'
   evil=p/'evil.cif';evil.write_text(src.read_text()+'\n_iso_parent-to-child.transform_Pp_abc \'a,b,c;__import__("os"),0,0\'\n')
   with self.assertRaisesRegex(ValueError,'ISODISTORT'):r._safe_cif(evil,p/'normalized.cif')
 def test_cif_symmetry_expression_rejected(self):
  sys.path.insert(0,str(ROOT/'work/rietveld15/deps'))
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t);src=ROOT/'resources/materials15/rietveld/refinement/PbSO4-Wyckoff.cif'
   evil=p/'evil.cif';evil.write_text(src.read_text().replace('1  x,y,z',"1  '__import__(os),y,z'"))
   with self.assertRaisesRegex(ValueError,'对称操作'):r._safe_cif(evil,p/'normalized.cif')
 def test_anisotropic_cif_not_silently_simplified(self):
  sys.path.insert(0,str(ROOT/'work/rietveld15/deps'))
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t);src=ROOT/'resources/materials15/rietveld/refinement/PbSO4-Wyckoff.cif'
   special=p/'aniso.cif';special.write_text(src.read_text()+'\n_atom_site_aniso_U_11 0.01\n')
   with self.assertRaisesRegex(ValueError,'各向异性'):r._safe_cif(special,p/'normalized.cif')
 def test_orphan_worker_exits(self):
  with tempfile.TemporaryDirectory() as t:
   env={**os.environ,'VOLTFigure_RIETVELD_PARENT_PID':'-1'}
   p=subprocess.run([sys.executable,str(ROOT/'backend/rietveld_engine.py'),'--worker',str(pathlib.Path(t)/'missing.json'),t],env=env,capture_output=True,timeout=5)
   self.assertEqual(p.returncode,125)
 def test_timeout_kills_owned_process(self):
  with tempfile.TemporaryDirectory() as t:
   p=ROOT/'resources/materials15/rietveld';req={'axis':'two_theta_deg','data_file':str(p/'pbso4.csv'),'instrument_file':str(p/'refinement/INST_XRY.PRM'),'cif_files':[str(p/'refinement/PbSO4-Wyckoff.cif')]}
   real=subprocess.Popen;children=[]
   def start(*args,**kwargs):
    child=real(*args,**kwargs);children.append(child);return child
   with patch.object(r.subprocess,'Popen',side_effect=start):
    with self.assertRaisesRegex(ValueError,'已停止'):r.refine(req,t,timeout=.001)
   self.assertEqual(len(children),1);self.assertIsNotNone(children[0].poll())
 @unittest.skipUnless(os.name=='posix','Parent cancellation verified on POSIX')
 def test_actual_parent_cancellation(self):
  with tempfile.TemporaryDirectory() as t:
   out=pathlib.Path(t);sample=ROOT/'resources/materials15/rietveld'
   req={'axis':'two_theta_deg','data_file':str(sample/'pbso4.csv'),'instrument_file':str(sample/'refinement/INST_XRY.PRM'),'cif_files':[str(sample/'refinement/PbSO4-Wyckoff.cif')]}
   (out/'request.json').write_text(json.dumps(req))
   code="import os,sys,time,subprocess,pathlib; p=pathlib.Path(sys.argv[1]); env={**os.environ,'VOLTFigure_RIETVELD_PARENT_PID':str(os.getpid())}; f=(p/'worker.log').open('w'); child=subprocess.Popen([sys.executable,sys.argv[2],'--worker',str(p/'request.json'),str(p)],env=env,stdout=f,stderr=f,start_new_session=True); (p/'pid').write_text(str(child.pid)); time.sleep(60)"
   parent=subprocess.Popen([sys.executable,'-c',code,t,str(ROOT/'backend/rietveld_engine.py')]);child=None
   try:
    until=time.monotonic()+8
    while time.monotonic()<until and not (out/'pid').exists():time.sleep(.1)
    self.assertTrue((out/'pid').exists());child=int((out/'pid').read_text())
    until=time.monotonic()+10
    while time.monotonic()<until and 'VOLTFIGURE_REFINEMENT_STAGE' not in (out/'worker.log').read_text():time.sleep(.1)
    self.assertIn('VOLTFIGURE_REFINEMENT_STAGE',(out/'worker.log').read_text())
    parent.terminate();parent.wait(timeout=3)
    gone=False
    for _ in range(40):
     try:os.kill(child,0)
     except ProcessLookupError:gone=True;break
     time.sleep(.1)
    self.assertTrue(gone,'Orphaned refinement worker must stop within four seconds');child=None
   finally:
    if parent.poll() is None:parent.kill();parent.wait()
    if child is not None:
     try:os.kill(child,signal.SIGKILL)
     except ProcessLookupError:pass
 def test_missing_sigma_rejected_in_actual_engine(self):
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t);f=p/'nosigma.xy';f.write_text('two_theta_deg intensity\n'+'\n'.join(f'{10+i/10} 100' for i in range(30)))
   with self.assertRaisesRegex(ValueError,'标准差'):
    r.refine({'axis':'two_theta_deg','data_file':str(f),'instrument_file':str(ROOT/'resources/materials15/rietveld/refinement/INST_XRY.PRM'),'cif_files':[str(ROOT/'resources/materials15/rietveld/refinement/PbSO4-Wyckoff.cif')]},p/'out')
if __name__=='__main__':unittest.main(verbosity=2)
