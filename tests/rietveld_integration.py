"""Actual GSAS-II -> main materials artifacts -> native PPTX -> exact redraw."""
import copy,json,os,pathlib,shutil,subprocess,sys,time,unittest,zipfile
from unittest.mock import patch
import numpy as np
from PIL import Image
ROOT=pathlib.Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import materials_engine as m,rietveld_engine as e,refinement_inputs as inputs,exporter,worker
from plot_engine import DEFAULT
WORK=ROOT/('build/v'+json.loads((ROOT/'package.json').read_text())['version'])/'rietveld-integration';OUT=ROOT/('outputs/v'+json.loads((ROOT/'package.json').read_text())['version']);WORK.mkdir(parents=True,exist_ok=True);OUT.mkdir(parents=True,exist_ok=True)
REPORT={'tests':{},'checks':{},'artifacts':{}}
def fresh(path):
 if path.exists():shutil.rmtree(path)
 return path
class Integration(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.data=ROOT/'resources/materials15/rietveld/pbso4.csv';cls.meta=m.metadata(cls.data)
  cls.preset=next(x for x in json.loads((ROOT/'resources/materials/presets.json').read_text()) if x['id']=='xrd_rietveld')
  cls.config=m.merge(DEFAULT,cls.preset['patch']);cls.artifact=fresh(WORK/'artifact');cls.export=fresh(OUT/'rietveld-export')
 def test_01_missing_cif(self):
  meta=copy.deepcopy(self.meta);meta.pop('refinement_inputs')
  with self.assertRaisesRegex(ValueError,'CIF'):inputs.resolve(self.data,meta)
 def test_02_invalid_hash(self):
  meta=copy.deepcopy(self.meta);meta['refinement_inputs']['cif_files'][0]['sha256']='0'*64
  with self.assertRaisesRegex(ValueError,'指纹'):inputs.resolve(self.data,meta)
 def test_03_external_path(self):
  for path in ('../../outside.cif',str(self.data)):
   meta=copy.deepcopy(self.meta);meta['refinement_inputs']['cif_files'][0]['path']=path
   with self.assertRaisesRegex(ValueError,'外部路径'):inputs.resolve(self.data,meta)
 def test_04_missing_sigma_main_engine(self):
  source=WORK/'missing-sigma';source.mkdir(exist_ok=True);data=source/'data.csv';data.write_text('two_theta_deg,intensity\n'+'\n'.join(f'{20+i/10},100' for i in range(30)))
  meta=copy.deepcopy(self.meta);meta['refinement_inputs']=inputs.copy_to(self.data,meta,source);m.write(data.with_suffix('.metadata.json'),meta)
  with self.assertRaisesRegex(ValueError,'标准差'):m.render({'path':str(data),'out':str(fresh(WORK/'missing-sigma-output'))},self.config)
 def test_05_import_copies_trusted_structures(self):
  dest=fresh(WORK/'imported');result=m.import_data({'path':str(self.data),'target':str(dest)})
  meta=m.metadata(result['path']);cifs,inst=inputs.resolve(result['path'],meta)
  self.assertTrue(all(p.is_relative_to(dest) for p in [*cifs,inst]));self.assertEqual(inputs.sha(cifs[0]),self.meta['refinement_inputs']['cif_files'][0]['sha256'])
 def test_06_cif_uses_local_stream_instead_of_url_reader(self):
  cifs,_=inputs.resolve(self.data,self.meta)
  source=cifs[0];target=WORK/'sandbox-safe.cif';fingerprint=inputs.sha(source)
  with patch.object(sys,'path',[str(e.ENGINE/'deps'),*sys.path]),patch('urllib.request.FileHandler.open_local_file',side_effect=PermissionError('System MIME configuration unavailable')):
   e._safe_cif(source,target)
  self.assertTrue(target.read_text().startswith('data_validated_structure\n'))
  self.assertEqual(inputs.sha(source),fingerprint)
 def test_10_true_main_artifact(self):
  start=time.monotonic();r=m.render({'path':str(self.data),'out':str(self.artifact),'instruction':'Rietveld integration acceptance'},self.config)
  self.assertAlmostEqual(r['project']['calculations'][0]['steps'][0]['metrics']['Rwp'],16.64620452685,places=5)
  self.assertTrue(r['project']['calculations'][0]['steps'][0]['rietveld']);exporter.verified(self.artifact)
  saved=json.loads((self.artifact/'rietveld_result.json').read_text());self.assertEqual(len(saved['reflections']),383)
  self.assertEqual(r['project']['input_sha256'],inputs.sha(self.data));self.assertFalse(r['project']['raster_source'])
  self.assertGreater(len(r['measurements']),20);self.assertTrue(m.interpret({'artifact':str(self.artifact)})['available'])
  REPORT['metrics']=saved['metrics'];REPORT['render_seconds']=round(time.monotonic()-start,3)
  REPORT['artifacts']['verified_source']=str(self.artifact)
  shutil.copy2(self.artifact/'preview.png',ROOT/'resources/research/previews/xrd_rietveld.png')
 def test_20_default_png_pptx_with_code(self):
  r=worker.run({'action':'bundle','artifact':str(self.artifact),'target':str(self.export)})
  self.assertEqual(r['formats'],['png','pptx']);self.assertEqual(sorted(p.name for p in (self.export/'figures').iterdir()),['figure.png','figure.pptx'])
  self.assertTrue((self.export/'code/rietveld_visualizer.py').exists());self.assertTrue((self.export/'data/rietveld_result.json').exists())
  manifest=json.loads((self.export/'metadata/manifest.json').read_text());self.assertEqual(len(manifest['correspondence']),2)
  image=Image.open(self.export/'figures/figure.png');self.assertGreater(image.width,2000)
  with zipfile.ZipFile(self.export/'figures/figure.pptx') as archive:
   slide=archive.read('ppt/slides/slide1.xml').decode();names=archive.namelist()
  self.assertNotIn('<p:pic>',slide);self.assertGreater(slide.count('<p:sp>'),5000);self.assertFalse(any(n.startswith('ppt/media/') for n in names))
  self.assertIn('Rwp',slide);self.assertIn('GOF',slide)
  REPORT['export']={'formats':r['formats'],'native_shapes':slide.count('<p:sp>'),'raster_images':0,'png_pixels':list(image.size)};REPORT['artifacts']['export']=str(self.export)
 def test_21_exact_reproduction(self):
  env={**os.environ,'MPLCONFIGDIR':str(ROOT/'backend/.cache/matplotlib')}
  result=subprocess.run([sys.executable,str(self.export/'code/reproduce.py'),'--verify'],env=env,capture_output=True,text=True,timeout=120)
  self.assertEqual(result.returncode,0,result.stdout+result.stderr)
  verification=json.loads((self.export/'reproduced/verification.json').read_text());self.assertTrue(all(v['matches_original'] for v in verification['figures'].values()))
  REPORT['reproduction']=verification
 def test_30_style_edit_reuses_analysis_and_wildcard_wins(self):
  import matplotlib.pyplot as plt
  cfg=m.merge(self.config,{'style':{'series_styles':{'*':{'color':'#204DCC','line_pt':1.4},'Calculated':{'color':'#CC302A'}}}})
  out=fresh(WORK/'edited')
  with patch.object(e,'refine',side_effect=AssertionError('Appearance edit must not start GSAS-II')),patch.object(plt,'close'):
   r=m.render({'path':str(self.data),'out':str(out),'parent':str(self.artifact/'project.json')},cfg);fig=plt.gcf()
   lines={line.get_label():line for line in fig.axes[0].lines};self.assertEqual(lines['Observed'].get_color(),'#204DCC');self.assertEqual(lines['Calculated'].get_color(),'#CC302A')
   self.assertTrue(all(abs(line.get_linewidth()-1.4)<1e-9 for line in lines.values()));self.assertTrue(r['project']['calculations'][0]['steps'][0]['reused_verified_analysis'])
  plt.close(fig);self.assertEqual(inputs.sha(out/'rietveld_result.json'),inputs.sha(self.artifact/'rietveld_result.json'))
  REPORT['checks']['style_reused_without_refinement']=True;REPORT['checks']['wildcard_and_specific_precedence']=True
 def test_31_hide_tracks_does_not_leave_invalid_default_selectors(self):
  import matplotlib.pyplot as plt
  cfg=m.merge(self.config,{'materials':{'show_bragg':False,'show_difference':False,'show_refinement_metrics':False}})
  out=fresh(WORK/'hidden')
  with patch.object(e,'refine',side_effect=AssertionError('Track visibility edit must not start GSAS-II')),patch.object(plt,'close'):
   r=m.render({'path':str(self.data),'out':str(out),'parent':str(self.artifact/'project.json')},cfg);fig=plt.gcf()
   self.assertEqual(len(fig.axes[0].lines),2);self.assertFalse(any('Rwp' in text.get_text() for text in fig.axes[0].texts))
  plt.close(fig);REPORT['checks']['track_visibility']=True
 def test_32_global_and_color_wildcards_override_template(self):
  import rietveld_visualizer as rv,visualizer as v
  points=[{'series':n,'x':1.,'y':2.,'phase':'data','cell_id':n} for n in ('Observed','Calculated','Difference (offset)','Bragg phase')]
  cfg=m.merge(self.config,{'style':{'colors':{'*':'#AABBCC'},'marker':'*','marker_pt':4,'line_style':'--','line_pt':2}})
  captured={}
  def capture(points,x,y,c,target,attribution):captured.update(c);return {}
  with patch.object(v,'draw_plot',side_effect=capture):rv.draw_plot(points,'x','y',cfg,self.artifact)
  for style in captured['style']['series_styles'].values():
   self.assertEqual(style['color'],'#AABBCC');self.assertEqual(style['marker'],'*');self.assertEqual(style['marker_pt'],4);self.assertEqual(style['line_style'],'--');self.assertEqual(style['line_pt'],2)
 def test_33_analysis_change_cannot_reuse_plot_export(self):
  import rietveld_visualizer as rv
  cfg=m.merge(self.config,{'materials':{'rietveld':{'max_cycles':7}}})
  with self.assertRaisesRegex(ValueError,'精修参数已改变'):rv.draw_plot([], 'x','y',cfg,self.artifact)
if __name__=='__main__':
 start=time.monotonic();result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Integration))
 REPORT['tests']={'run':result.testsRun,'errors':len(result.errors),'failures':len(result.failures),'seconds':round(time.monotonic()-start,3)}
 REPORT['status']='passed' if result.wasSuccessful() else 'failed';REPORT['limits']=['PbSO4 is a historical tutorial specimen, not a lithium-battery specimen.','GOF > 3 indicates model/statistical mismatch; successful integration is not publication-grade structure validation.','PPTX objects are editable native shapes/text, not linked Excel charts.']
 m.write(OUT/'rietveld-integration.json',REPORT);sys.exit(0 if result.wasSuccessful() else 1)
