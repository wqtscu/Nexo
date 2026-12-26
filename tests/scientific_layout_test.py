import csv,copy,hashlib,json,sys,tempfile,unittest,zipfile,subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import plot_engine as p,research_engine as r,table_io,exporter
from scientific_layout import validate
OUT=ROOT/'outputs'/('v'+json.loads((ROOT/'package.json').read_text())['version'])
BUILD=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version'])
class LayoutTest(unittest.TestCase):
 def setUp(self):self.tmp=tempfile.TemporaryDirectory(dir=BUILD);self.root=Path(self.tmp.name)
 def tearDown(self):self.tmp.cleanup()
 def table(self,patch,name='out'):
  source=ROOT/'resources/research/iris.csv'
  config=r.merge(p.DEFAULT,{'plot_type':'scatter','mapping':{'x':'sample_index','y':['sepal_length_cm','petal_length_cm']},'style':{'width_mm':150,'height_mm':100,'font_pt':9,**patch}})
  return r.render({'path':str(source),'out':str(self.root/name)},config)
 def test_general_dual_axis_and_native_export(self):
  o=self.table({'series_axes':{'petal_length_cm':'right'},'ylabel':'Sepal length (cm)','y2label':'Petal length (cm)','ylim':[4,8],'y2lim':[0,8]})
  tpl=o['project']['resolved_template'];self.assertEqual(tpl['geometry']['y2lim'],[0,8]);self.assertEqual(tpl['geometry']['ylim'],[4,8]);self.assertEqual([x['axis'] for x in tpl['series_catalog']],['left','right'])
  scene=json.loads((self.root/'out/interaction.json').read_text());self.assertEqual([x['axis_role'] for x in scene['objects'] if x['kind']=='axes'],['left','right'])
  self.assertTrue(any(x.get('component')=='y_axis_title_right' and x['label']=='Petal length (cm)' for x in scene['objects']))
 def test_inset_values_geometry_components_and_reproduction(self):
  config={'series_axes':{'petal_length_cm':'right'},'ylim':[4,8],'y2lim':[0,8],'legend':'upper left','insets':[{'id':'zoom1','series':['sepal_length_cm'],'bounds':[.53,.1,.4,.36],'xlim':[30,50],'ylim':[4,6],'connectors':True,'xlabel':'Samples','font_pt':5}]}
  o=self.table(config);folder=self.root/'out';tpl=o['project']['resolved_template'];self.assertEqual(len(tpl['insets']),1);self.assertEqual(tpl['insets'][0]['xlim'],[30,50])
  scene=json.loads((folder/'interaction.json').read_text());self.assertTrue(any(x.get('inset_id')=='zoom1' and x['kind']=='axes' for x in scene['objects']))
  self.assertTrue(any(x.get('component')=='inset_zoom1_curve_0' for x in scene['objects']))
  self.assertIn('inset_zoom1_curve_0',(folder/'figure.svg').read_text());self.assertNotIn('<image ',(folder/'figure.svg').read_text())
  with zipfile.ZipFile(folder/'figure.pptx') as z:
   xml=z.read('ppt/slides/slide1.xml').decode();self.assertNotIn('<p:pic>',xml);self.assertIn('inset_zoom1_curve_0',xml);self.assertIn('y_axis_title_right',xml)
  exporter.bundle(folder,self.root/'export',['png','svg','pptx']);run=subprocess.run([sys.executable,str(self.root/'export/code/reproduce.py'),'--verify'],capture_output=True,text=True);self.assertEqual(run.returncode,0,run.stdout+run.stderr)
  # Preserve a public-data visual example with separated code/data/metadata.
  import shutil
  target=OUT/'dual-axis-inset';shutil.rmtree(target,ignore_errors=True);shutil.copytree(self.root/'export',target)
 def test_four_y_axes_and_top_calibrated_display(self):
  source=self.root/'recorded.csv';source.write_text('time_ms,capacity_mAh,efficiency_pct,temperature_C,voltage_V\n0,100,98,20,3.1\n1000,99,99,21,3.2\n2000,98,99.5,22,3.3\n')
  c=r.merge(p.DEFAULT,{'plot_type':'line','mapping':{'x':'time_ms','y':['capacity_mAh','efficiency_pct','temperature_C','voltage_V']},'style':{'width_mm':180,'height_mm':110,'series_axes':{'efficiency_pct':'right','temperature_C':'right2','voltage_V':'right3'},'extra_y_axes':[{'id':'right2','label':'Temperature (°C)','lim':[10,30]},{'id':'right3','label':'Voltage (V)','lim':[3,4]}],'secondary_x':{'scale':.001,'offset':0,'label':'Time (s)'},'y2label':'Efficiency (%)'}})
  out=r.render({'path':str(source),'out':str(self.root/'out')},c);catalog=out['project']['resolved_template']['geometry']['axis_catalog'];self.assertEqual([a['id'] for a in catalog],['left','right','right2','right3','top']);self.assertEqual(catalog[-1]['xlim'],[v*.001 for v in catalog[0]['xlim']]);self.assertEqual(catalog[2]['ylim'],[10,30]);self.assertEqual(catalog[0]['ylabel'],'capacity_mAh')
  import shutil
  target=OUT/'four-axes-synthetic';shutil.rmtree(target,ignore_errors=True);exporter.bundle(self.root/'out',target,['png','svg','pptx'])
 def test_battery_capacity_ce_uses_verified_pairs(self):
  source=ROOT/'resources/samples/binder_paired_specific.csv';before=hashlib.sha256(source.read_bytes()).hexdigest();c=p.validate_config({'plot_type':'cycling_ce','capacity_unit':'mAh_g','style':{'y2lim':[80,110],'ylabel':'Specific capacity (mAh g⁻¹)','y2label':'Coulombic efficiency (%)','insets':[{'id':'early','axis':'left','bounds':[.5,.12,.4,.38],'xlim':[1,3],'ylim':[140,180]}]}})
  result=p.render(source,c,self.root/'battery');self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(),before);self.assertTrue(any(x['axis']=='right' for x in result['resolved_template']['series_catalog']))
  raw=list(csv.DictReader(source.read_text().splitlines()));display=list(csv.DictReader((self.root/'battery/plot_data.csv').read_text().splitlines()));right=[v for v in display if v.get('axis')=='right'];self.assertTrue(right)
  for v in right:
   row=next(x for x in raw if x['cell_id']==v['cell_id'] and int(x['cycle_index'])==int(v['cycle_index']));self.assertAlmostEqual(float(v['y']),float(row['discharge_capacity_mAh_g'])/float(row['charge_capacity_mAh_g'])*100)
  import shutil
  target=OUT/'battery-capacity-ce-inset';shutil.rmtree(target,ignore_errors=True);exporter.bundle(self.root/'battery',target,['png','svg','pptx'])
 def test_uncertainty_and_mixed_renderers(self):
  source=self.root/'supplied.csv';source.write_text('x,mean,lo,hi,voltage\n1,10,8,13,3.1\n2,12,11,16,3.2\n3,11,10,14,3.3\n')
  base={'plot_type':'line','mapping':{'x':'x','y':['mean'],'lower':'lo','upper':'hi'},'style':{'error_display':'both','step_where':'post','insets':[{'id':'detail','bounds':[.5,.1,.4,.4]}]}}
  c=r.merge(p.DEFAULT,base);o=r.render({'path':str(source),'out':str(self.root/'band')},c)
  rows=list(csv.DictReader((self.root/'band/plot_data.csv').read_text().splitlines()));self.assertEqual([float(x['y_lower']) for x in rows],[8,11,10]);svg=(self.root/'band/figure.svg').read_text();self.assertIn('error_0_band',svg);self.assertIn('inset_detail_uncertainty_0_band',svg);self.assertNotIn('<image ',svg)
  c=r.merge(p.DEFAULT,{'plot_type':'line','mapping':{'x':'x','y':['mean','voltage']},'style':{'series_renderers':{'mean':'bar'},'series_axes':{'voltage':'right'},'insets':[{'id':'bars','bounds':[.5,.1,.4,.4],'series':['mean']}]}});r.render({'path':str(source),'out':str(self.root/'mixed')},c);svg=(self.root/'mixed/figure.svg').read_text();self.assertIn('mixed_bar_0_0',svg);self.assertIn('inset_bars_mixed_bar_0_0',svg)
  import shutil
  for name in ('band','mixed'):
   target=OUT/name;shutil.rmtree(target,ignore_errors=True);exporter.bundle(self.root/name,target,['png','svg','pptx']);run=subprocess.run([sys.executable,str(target/'code/reproduce.py'),'--verify'],capture_output=True,text=True);self.assertEqual(run.returncode,0,run.stdout+run.stderr)
  invalid=source.read_text().replace('1,10,8,13','1,10,11,13');source.write_text(invalid)
  with self.assertRaisesRegex(ValueError,'lower'):r.render({'path':str(source),'out':str(self.root/'bad')},r.merge(p.DEFAULT,base))
 def test_invalid_layout_rejected_and_right_negative_values_do_not_poison_left_log(self):
  for patch in [{'insets':[{'id':'x','bounds':[.8,.8,.5,.5]}]},{'series_axes':{'x':'fake'}},{'secondary_x':{'scale':0}},{'extra_y_axes':[{'id':'right2','lim':[3,2]}]}]:
   with self.assertRaises(ValueError):p.validate_config({'style':patch})
  with self.assertRaisesRegex(ValueError,'找不到'):self.table({'series_axes':{'missing':'right'}})
  with self.assertRaisesRegex(ValueError,'一种纵轴'):self.table({'series_axes':{'petal_length_cm':'right'},'insets':[{'id':'x','bounds':[.5,.2,.4,.4],'series':['sepal_length_cm','petal_length_cm']}]},'mixed')
  source=self.root/'signed.csv';source.write_text('x,a,b\n1,1,-2\n2,10,-1\n3,100,0\n');c=r.merge(p.DEFAULT,{'plot_type':'line','mapping':{'x':'x','y':['a','b']},'style':{'series_axes':{'b':'right'},'yscale':'log'}});r.render({'path':str(source),'out':str(self.root/'validlog')},c)
if __name__=='__main__':unittest.main()
