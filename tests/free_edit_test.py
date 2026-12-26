"""Regression for actual user requests: axes, labels, overlays, derived values and exact export."""
import unittest,tempfile,copy,csv,json,sys,subprocess,io
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
import plot_engine as p
from exporter import bundle
class FreeEditTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.d=Path(self.tmp.name);self.src=ROOT/'resources/faraday_rate_curves.csv';self.config=p.merge_patch(p.DEFAULT,{'plot_type':'rate'})
 def tearDown(self):self.tmp.cleanup()
 def render(self,patch=None,name='a',inputs=None):
  c=p.merge_patch(self.config,patch or {});proj=p.render(self.src,c,self.d/name,inputs=inputs);return proj,(self.d/name/'figure.svg').read_text()
 def test_partial_axis_bounds_and_regular_ticks_do_not_change_numbers(self):
  base,_=self.render(name='base');r,svg=self.render({'style':{'ylim':[3000,None],'xtick_step':.5,'ytick_step':500,'show_top':False,'xlabel':'倍率'}})
  self.assertEqual(base['plot_data_sha256'],r['plot_data_sha256']);self.assertEqual(r['resolved_template']['geometry']['ylim'][0],3000);self.assertIn('倍率',svg);self.assertIn('3500',svg)
 def test_true_rate_and_y_point_labels(self):
  r,svg=self.render({'style':{'point_labels':{'enabled':True,'fields':['rate','y'],'decimals':2}}});self.assertIn('0.10 C',svg);self.assertIn('4997.76',svg);self.assertEqual(sum(s['points'] for s in r['series']),4)
 def test_explicit_values_allow_disabling_automatic_rate_labels(self):
  _,svg=self.render({'rate_presentation':'by_cycle','style':{'rate_annotations':False,'point_labels':{'enabled':True,'fields':['y'],'decimals':2}}})
  import xml.etree.ElementTree as ET
  texts=[e.text for e in ET.fromstring(svg).iter('{http://www.w3.org/2000/svg}text')]
  self.assertIn('4997.76',texts);self.assertNotIn('0.1 C',texts);self.assertNotIn('1 C',texts)
  _,baseline=self.render({'rate_presentation':'by_cycle'},name='base')
  self.assertIn('0.1 C',baseline)
 def test_free_text_arrow_shapes_do_not_change_numbers(self):
  base,_=self.render(name='base');r,svg=self.render({'style':{'annotations':[{'text':'重点标注','x':.3,'y':.8,'coordinate':'axes','arrow_to':[.5,.5]}],'shapes':[{'type':'rectangle','x':.3,'y':.3,'width':.2,'height':.2,'coordinate':'axes'}]}});self.assertEqual(r['plot_data_sha256'],base['plot_data_sha256']);self.assertIn('重点标注',svg)
 def test_svg_components_are_independent_and_text_stays_editable(self):
  import xml.etree.ElementTree as ET
  _,svg=self.render({'derived_series':[{'id':'scaled','label':'scaled','source':'*','y_scale':1.2}],'style':{'title':'$Q$ editable title','xlabel':'倍率 (C)','annotations':[{'text':'文字标注','x':.6,'y':.8,'arrow_to':[.4,.6]}],'shapes':[{'type':'rectangle','x':.1,'y':.2,'width':.2,'height':.2}],'point_labels':{'enabled':True,'fields':['rate','y']}}})
  root=ET.fromstring(svg);ns='{http://www.w3.org/2000/svg}';ids={e.get('id'):e for e in root.iter() if e.get('id')}
  self.assertFalse(any(e.tag in (ns+'use',ns+'image') for e in root.iter()))
  self.assertEqual(len([x for x in ids if x.startswith('curve_0_point_')]),4)
  self.assertEqual(len([x for x in ids if x.startswith('curve_1_point_')]),4)
  for name in ['curve_0','curve_1','x_axis_title','y_axis_title','figure_title','x_tick_label_1','y_tick_label_1','spine_left','spine_bottom','legend_text_0','legend_symbol_0','point_label_0','annotation_0','annotation_arrow_0','shape_0']:
   self.assertIn(name,ids)
  self.assertIn('$Q$ editable title',[e.text for e in root.iter(ns+'text')])
  self.assertIn('倍率 (C)',[e.text for e in root.iter(ns+'text')])
  self.assertEqual(len(ids),len([e for e in root.iter() if e.get('id')]))
 def test_two_sources_with_identical_cell_ids_stay_separate(self):
  inputs=[{'path':str(self.src),'dataset_id':x,'label':x} for x in ['table_A','table_B']]
  r,_=self.render(inputs=inputs);self.assertEqual(len(r['series']),2);self.assertEqual([s['points'] for s in r['series']],[4,4]);self.assertEqual(len(r['inputs']),2);self.assertEqual(r['inputs'][0]['input_sha256'],r['inputs'][1]['input_sha256'])
 def test_source_id_selects_exact_input_for_derivation_and_styling(self):
  r,svg=self.render({'derived_series':[{'id':'scaled_A','label':'A x1.2','source':'table_A','y_scale':1.2},{'id':'scaled_B','label':'B x1.2','source':'table_B','y_scale':1.2}],'style':{'legend_labels':{'table_A':'A original','table_B':'B original','scaled_A':'A scaled','scaled_B':'B scaled'},'series_styles':{'table_A':{'color':'#123456'},'table_B':{'color':'#654321'},'scaled_A':{'color':'#0000ff'},'scaled_B':{'color':'#0000ff'}}}},inputs=[{'path':str(self.src),'dataset_id':x,'label':x} for x in ['table_A','table_B']])
  self.assertEqual([s['points'] for s in r['series']],[4,4,4,4]);self.assertEqual(r['series'][2]['source_dataset_id'],'table_A');self.assertEqual(r['series'][3]['source_dataset_id'],'table_B')
  for text in ['A original','B original','A scaled (derived)','B scaled (derived)','#123456','#654321','#0000ff']:self.assertIn(text,svg)
 def test_explicit_derived_curve_preserves_original_and_formula(self):
  r,svg=self.render({'derived_series':[{'id':'scaled','label':'y x1.2','source':'*','y_scale':1.2}]})
  values=list(csv.DictReader(io.StringIO((self.d/'a/plot_data.csv').read_text())));original=[v for v in values if not v['derived_id']];derived=[v for v in values if v['derived_id']];self.assertEqual(len(original),4);self.assertEqual(len(derived),4)
  for a,b in zip(original,derived):self.assertAlmostEqual(float(b['y']),float(a['y'])*1.2);self.assertEqual(float(b['base_y']),float(a['y']))
  self.assertEqual(p.digest(self.src),r['input_sha256']);self.assertIn('(derived)',svg);self.assertEqual(r['derived_series'][0]['y_scale'],1.2)
 def test_overlay_and_derived_export_reproduces_exactly(self):
  c=p.merge_patch(self.config,{'layers':[{'dataset_id':'a'},{'dataset_id':'b'}],'derived_series':[{'id':'scaled','label':'x1.2','source':'*','y_scale':1.2}],'style':{'ylim':[3000,None],'ytick_step':500,'point_labels':{'enabled':True,'fields':['rate','y']},'annotations':[{'text':'验证','x':.5,'y':.8}]}})
  inputs=[{'path':str(self.src),'dataset_id':x,'label':x} for x in ['a','b']];p.render(self.src,c,self.d/'a',inputs=inputs);target=self.d/'portable';bundle(self.d/'a',target,['svg','pdf','png'])
  self.assertTrue((target/'data/inputs/input_2.csv').exists());self.assertTrue((target/'metadata/input_metadata/experiment_2.json').exists());manifest=json.loads((target/'metadata/manifest.json').read_text());self.assertEqual(len(manifest['correspondence'][0]['all_inputs']),2)
  cmd=subprocess.run([sys.executable,str(target/'code/reproduce.py'),'--verify'],capture_output=True,text=True);self.assertEqual(cmd.returncode,0,cmd.stdout+cmd.stderr)
  (self.d/'a/inputs/input_2.csv').write_text('tampered')
  with self.assertRaisesRegex(ValueError,'一致性'):bundle(self.d/'a',self.d/'bad',['svg'])
 def test_gcd_overlay_and_derived_legends_do_not_merge(self):
  self.config=p.merge_patch(self.config,{'plot_type':'gcd','cycles':[2],'derived_series':[{'id':'scaled','label':'y x1.01','source':'*','y_scale':1.01}]})
  r,svg=self.render(inputs=[{'path':str(self.src),'dataset_id':x,'label':x} for x in ['one','two']]);self.assertEqual(len(r['series']),8);self.assertIn('one · LG_M50_cell02, cycle 2',svg);self.assertIn('two · LG_M50_cell02, cycle 2',svg);self.assertIn('(derived)',svg)
 def test_templates_allow_complete_axis_and_dimension_override(self):
  r,svg=self.render({'template':'nature_2025','style':{'width_mm':160,'height_mm':110,'font_pt':14,'xlabel':'任意横轴标题','ylabel':'任意纵轴标题','xlim':[0,2],'ylim':[2000,6500]}});self.assertEqual(r['resolved_template']['width_mm'],160);self.assertEqual(r['resolved_template']['font_pt'],14);self.assertIn('任意横轴标题',svg)
 def test_invalid_nested_and_executable_fields_still_rejected(self):
  for patch in [{'layers':[{'dataset_id':'a','path':'/secret'}]},{'derived_series':[{'id':'x','label':'bad','source':'*','code':'eval'}]},{'style':{'point_labels':{'fields':['raw_guess']}}},{'style':{'xtick_step':0}}]:
   with self.assertRaises(p.ValidationError):p.merge_patch(self.config,patch)
 def test_too_dense_ticks_or_labels_report_reason(self):
  with self.assertRaisesRegex(p.ValidationError,'刻度过密'):self.render({'style':{'xtick_step':.000001}})
  self.config=p.merge_patch(self.config,{'plot_type':'gcd','cycles':[2]})
  with self.assertRaisesRegex(p.ValidationError,'300'):self.render({'style':{'point_labels':{'enabled':True}}},name='dense')
 def test_incompatible_overlay_fails_with_reason(self):
  with self.assertRaises(p.ValidationError):self.render(inputs=[{'path':str(self.src),'dataset_id':'a'},{'path':str(ROOT/'resources/samples/binder_cycling.csv'),'dataset_id':'b'}])
if __name__=='__main__':unittest.main(verbosity=2)
