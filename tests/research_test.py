"""Scientific safeguards, source preservation, all generic renders and portable exports."""
import copy,csv,json,math,os,subprocess,sys,tempfile,unittest,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import research_engine as r
import table_io as t
from exporter import bundle,images,verified
DEFAULT=json.loads((ROOT/'resources/config-contract.json').read_text())['default']
PRESETS=json.loads((ROOT/'resources/research/presets.json').read_text())

class ResearchMath(unittest.TestCase):
 def config(self,patch):return r.merge(DEFAULT,patch)
 def compute(self,rows,patch):return r.compute(rows,list(rows[0]),self.config(patch))
 def test_source_profile_and_real_public_dataset(self):
  d=t.inspect(ROOT/'resources/research/iris.csv');self.assertEqual(d['rows'],150);self.assertEqual(d['quality']['missing_cells'],0);self.assertIn('CC BY 4.0',d['meta']['license']);self.assertEqual(d['meta']['source_file'],'bezdekIris.data')
 def test_config_and_chronology_are_not_mutated(self):
  rows=[{'x':2,'y':4},{'x':1,'y':3},{'x':2,'y':5}];cfg=self.config({'plot_type':'line','mapping':{'x':'x','y':['y']}});original=copy.deepcopy(cfg)
  points,*_=r.compute(rows,['x','y'],cfg);self.assertEqual(cfg,original);self.assertEqual([p['x'] for p in points],[2,1,2]);self.assertEqual(len(points),3)
 def test_mean_sd_sem_are_exact_and_require_replicates(self):
  rows=[{'group':'A','value':2},{'group':'A','value':4},{'group':'B','value':6},{'group':'B','value':10}]
  patch={'plot_type':'bar','mapping':{'x':'group','y':['value']},'analysis':{'aggregation':'mean','error':'sd'}}
  points,_,_,_,methods=self.compute(rows,patch);self.assertEqual(points[0]['y'],3);self.assertAlmostEqual(points[0]['y_error'],math.sqrt(2));self.assertEqual(points[0]['n'],2)
  summary=methods[-1];self.assertEqual(summary['n_scope'],'total_series_observations');self.assertEqual(summary['n'],4);self.assertEqual([g['n'] for g in summary['groups']],[2,2]);self.assertEqual([g['mean'] for g in summary['groups']],[3,8])
  patch['analysis']['error']='sem';points,*_=self.compute(rows,patch);self.assertAlmostEqual(points[0]['y_error'],1)
  with self.assertRaisesRegex(ValueError,'至少 2'):self.compute(rows[:1],patch)
 def test_no_implicit_aggregation_or_bad_numeric_dropping(self):
  with self.assertRaisesRegex(ValueError,'多条记录'):self.compute([{'x':'A','y':1},{'x':'A','y':3}],{'plot_type':'bar','mapping':{'x':'x','y':['y']}})
  with self.assertRaisesRegex(ValueError,'不是有限数值'):self.compute([{'x':1,'y':'broken'}],{'plot_type':'scatter','mapping':{'x':'x','y':['y']}})
 def test_missing_rows_reported_and_error_mode(self):
  rows=[{'x':1,'y':2},{'x':2,'y':''}];patch={'plot_type':'scatter','mapping':{'x':'x','y':['y']}}
  points,x,y,w,m=self.compute(rows,patch);self.assertEqual(len(points),1);self.assertTrue(w);self.assertEqual(m[0]['omitted_rows'],[3])
  patch['analysis']={'missing':'error'}
  with self.assertRaisesRegex(ValueError,'缺失'):self.compute(rows,patch)
 def test_pearson_uses_common_complete_cases_and_rejects_constant(self):
  rows=[{'a':1,'b':2},{'a':2,'b':4},{'a':3,'b':6},{'a':4,'b':''}];patch={'plot_type':'correlation','mapping':{'y':['a','b']}}
  points,*_=self.compute(rows,patch);self.assertTrue(all(p['n']==3 for p in points));self.assertTrue(all(abs(p['value']-1)<1e-12 for p in points))
  with self.assertRaisesRegex(ValueError,'变异'):self.compute([{'a':1,'b':2}]*3,patch)
 def test_shared_histogram_counts_and_linear_fit(self):
  rows=[{'x':i,'y':2*i+1,'g':'A' if i<4 else 'B'} for i in range(1,7)]
  points,*_=self.compute(rows,{'plot_type':'histogram','mapping':{'y':['y'],'group':'g'},'analysis':{'bins':3}});self.assertEqual(sum(p['y'] for p in points),6);self.assertEqual([p['bin_left'] for p in points[:3]],[p['bin_left'] for p in points[3:]])
  points,x,y,w,methods=self.compute(rows,{'plot_type':'scatter','mapping':{'x':'x','y':['y']},'analysis':{'fit':'linear'}});fit=methods[-1];self.assertAlmostEqual(fit['slope'],2);self.assertAlmostEqual(fit['intercept'],1);self.assertAlmostEqual(fit['r_squared'],1);self.assertEqual(len(points),8)
 def test_filter_is_explicit_and_heatmap_missing_stays_empty(self):
  rows=[{'x':'A','y':'Q','v':2},{'x':'B','y':'Q','v':3},{'x':'A','y':'R','v':5}]
  patch={'plot_type':'heatmap','mapping':{'x':'x','y':['y'],'value':'v'}};points,x,y,w,m=self.compute(rows,patch);self.assertEqual(len(points),3);self.assertEqual(m[-1]['missing_cells'],1)
  with self.assertRaisesRegex(ValueError,'重复坐标'):self.compute(rows+[rows[0]],patch)
  patch['analysis']={'aggregation':'mean'};points,*_=self.compute(rows+[rows[0]],patch);self.assertEqual(len(points),3)
 def test_unknown_code_units_and_statistics_rejected(self):
  for patch in [{'plot_type':'scatter','analysis':{'fit':'spline'}},{'plot_type':'scatter','analysis':{'formula':'eval(x)'}},{'plot_type':'scatter','python':'import os'}]:
   with self.assertRaises(ValueError):self.config(patch)
  with self.assertRaisesRegex(ValueError,'字段'):self.compute([{'x':1,'y':2}],{'plot_type':'scatter','mapping':{'x':'made_up','y':['y']}})
 def test_local_import_needs_no_model_and_preserves_names_values(self):
  with tempfile.TemporaryDirectory() as temp:
   source=Path(temp)/'measurements.tsv';source.write_text('Time (s)\tSignal (mV)\tGroup\n0\t12.4\tA\n1\t\tB\n')
   result=t.import_table({'path':str(source),'target':str(Path(temp)/'private')});self.assertEqual(result['fields'],['Time (s)','Signal (mV)','Group']);self.assertEqual(result['quality']['missing_cells'],1);rows,_,_=t.read(result['path']);self.assertEqual(rows[0]['Signal (mV)'],'12.4')

class ResearchRender(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.temp=tempfile.TemporaryDirectory();cls.directory=Path(cls.temp.name);cls.outputs={}
  thumbs=ROOT/'resources/research/previews';thumbs.mkdir(exist_ok=True)
  for item in PRESETS:
   cfg=r.merge(DEFAULT,item['patch']);out=cls.directory/item['id'];result=r.render({'path':str(ROOT/'resources/research'/item['file']),'out':str(out),'instruction':'Deterministic public sample'},cfg);cls.outputs[item['id']]=(out,result)
   import shutil
   shutil.copy2(out/'preview.png',thumbs/(item['id']+'.png'))
   print('Rendered',item['id'],result['rows'],'points',flush=True)
 @classmethod
 def tearDownClass(cls):cls.temp.cleanup()
 def test_eight_types_use_editable_svg_and_native_pptx(self):
  ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
  for kind,(out,result) in self.outputs.items():
   with self.subTest(kind=kind):
    verified(out);
    if kind in ('bar','box','violin'):self.assertIn('setosa',(out/'figure.svg').read_text())
    if kind=='correlation':self.assertIn('Sepal length',(out/'figure.svg').read_text())
    svg=ET.parse(out/'figure.svg').getroot();self.assertFalse(any(x.tag.endswith('}image') for x in svg.iter()));self.assertTrue(any(x.tag.endswith('}text') for x in svg.iter()))
    with zipfile.ZipFile(out/'figure.pptx') as z:
     self.assertFalse(any(n.startswith('ppt/media/') for n in z.namelist()));slide=ET.fromstring(z.read('ppt/slides/slide1.xml'));self.assertFalse(slide.findall('.//p:pic',ns));self.assertGreater(len(slide.findall('.//p:sp',ns)),15)
 def test_default_export_and_matching_code_bundle(self):
  out,result=self.outputs['scatter'];target=self.directory/'images';images(out,target,['png','svg']);self.assertEqual(sorted(x.name for x in target.iterdir()),['figure.png','figure.svg'])
  target=self.directory/'bundle';bundle(out,target,['svg','pptx']);manifest=json.loads((target/'metadata/manifest.json').read_text());self.assertEqual(len(manifest['correspondence']),2);self.assertTrue((target/'data/input.csv').is_file());self.assertTrue((target/'code/visualizer.py').is_file())
  process=subprocess.run([sys.executable,str(target/'code/reproduce.py'),'--verify'],text=True,capture_output=True,env={**os.environ,'MPLCONFIGDIR':str(self.directory/'fonts')});self.assertEqual(process.returncode,0,process.stdout+process.stderr)
 def test_heatmap_color_and_cell_labels_preserve_correlations(self):
  item=next(p for p in PRESETS if p['id']=='correlation');cfg=r.merge(DEFAULT,item['patch'])
  cfg=r.merge(cfg,{'analysis':{'color_map':'cividis','color_range':[-1,1],'cell_labels':True,'color_label':'Pearson r'}})
  out=self.directory/'correlation-edited';result=r.render({'path':str(ROOT/'resources/research/iris.csv'),'out':str(out)},cfg)
  self.assertEqual(result['project']['plot_data_sha256'],self.outputs['correlation'][1]['project']['plot_data_sha256'])
  svg=(out/'figure.svg').read_text();self.assertIn('Pearson r',svg);self.assertIn('1.00',svg);self.assertNotIn('<image',svg)
 def test_natural_language_patch_freedom_keeps_measurements(self):
  item=PRESETS[0];cfg=r.merge(DEFAULT,item['patch']);base=self.outputs['scatter'][1]
  cfg=r.merge(cfg,{'style':{'legend_styles':{'*':{'marker':'*'}},'point_labels':{'enabled':True,'fields':['y'],'series':['setosa'],'every':10},'point_highlights':[{'series':'setosa','point_indices':[3],'marker':'o','color':'#ff0000','label':'异常'}],'xlabel':'Edited axis'}})
  out=self.directory/'edited';result=r.render({'path':str(ROOT/'resources/research/iris.csv'),'out':str(out)},cfg);self.assertEqual(base['project']['plot_data_sha256'],result['project']['plot_data_sha256']);svg=(out/'figure.svg').read_text();self.assertIn('异常',svg);self.assertIn('Edited axis',svg);self.assertIn('point_highlight_0_0',svg)

if __name__=='__main__':unittest.main(verbosity=2)
