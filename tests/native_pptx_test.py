"""User-facing edit regressions and native PPTX scientific reproducibility."""
import unittest,sys,json,tempfile,subprocess,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import plot_engine as p
from exporter import bundle,images
NS={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
class NativeAndFreedom(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.tmp=tempfile.TemporaryDirectory();cls.root=Path(cls.tmp.name);cls.source=ROOT/'resources/faraday_rate_curves.csv'
  cls.base=p.merge_patch(p.DEFAULT,{'plot_type':'rate','template':'nature_2025'})
  cls.initial=p.render(cls.source,cls.base,cls.root/'original')
 @classmethod
 def tearDownClass(cls):cls.tmp.cleanup()
 def render(self,patch):
  out=self.root/self._testMethodName;c=p.merge_patch(self.base,patch);r=p.render(self.source,c,out);self.assertEqual(r['plot_data_sha256'],self.initial['plot_data_sha256']);return out,r
 def test_consecutive_partial_curve_updates_keep_color_and_inherit_wildcard(self):
  c=p.merge_patch(self.base,{'style':{'series_styles':{'*':{'line_pt':2,'alpha':.6},'curve:1':{'color':'#ad1234'}}}})
  c=p.merge_patch(c,{'style':{'series_styles':{'curve:1':{'marker':'*','marker_pt':8}}}})
  self.assertEqual(c['style']['series_styles']['curve:1']['color'],'#ad1234')
  out=self.root/self._testMethodName;p.render(self.source,c,out);svg=(out/'figure.svg').read_text();self.assertIn('#ad1234',svg);self.assertIn('stroke-width: 2',svg);self.assertIn('opacity: 0.6',svg)
 def test_native_pptx_has_independent_editable_text_paths_markers_and_correct_package(self):
  out,r=self.render({'style':{'title':'Editable title','legend_styles':{'*':{'marker':'*'}},'point_labels':{'enabled':True},'point_highlights':[{'series':'curve:1','point_indices':[3],'label':'异常'}],'annotations':[{'text':'Exact measured third point','point_ref':{'series':'curve:1','index':3},'offset':[8,18]}]}})
  with zipfile.ZipFile(out/'figure.pptx') as z:
   self.assertFalse(any(n.startswith('ppt/media/') or n.endswith('.svg') for n in z.namelist()))
   for name in z.namelist():ET.fromstring(z.read(name))
   slide=ET.fromstring(z.read('ppt/slides/slide1.xml'));self.assertFalse(slide.findall('.//p:pic',NS));shapes=slide.findall('.//p:sp',NS);names=[s.find('p:nvSpPr/p:cNvPr',NS).get('name') for s in shapes]
   for prefix in ['curve_0','figure_title','legend_text','point_label','point_highlight','annotation','x_axis_title','y_axis_title','x_tick_label','spine_left']:self.assertTrue(any(n.startswith(prefix) for n in names),prefix)
   self.assertEqual(sum(n.startswith('curve_0 / path') for n in names),5) # one actual polyline + four independent point markers
   texts=[e.text for e in slide.findall('.//a:t',NS)];self.assertIn('Editable title',texts);self.assertIn('4997.76',texts);self.assertIn('异常',texts)
   master=ET.fromstring(z.read('ppt/slideMasters/slideMaster1.xml'));self.assertIsNotNone(master.find('p:txStyles/p:titleStyle',NS))
   content=z.read('[Content_Types].xml').decode();self.assertIn('presentation.main+xml',content);self.assertNotIn('presentation.main.xml',content)
   rels=z.read('ppt/_rels/presentation.xml.rels').decode();self.assertIn('/theme',rels)
 def test_individual_annotation_update_and_delete_preserve_other_components(self):
  a=[{'text':'first','x':.2,'y':.8,'arrow_to':[.1,.6]},{'text':'keep','x':.8,'y':.8}]
  c=p.merge_patch(self.base,{'style':{'annotations':a}})
  c=p.merge_patch(c,{'edit_operations':[{'target':'annotations','action':'update','index':1,'values':{'text':'moved','x':.4,'arrow_to':None}}]})
  self.assertEqual(c['style']['annotations'][1],a[1]);self.assertNotIn('arrow_to',c['style']['annotations'][0])
  c=p.merge_patch(c,{'edit_operations':[{'target':'annotations','action':'remove','index':1}]});self.assertEqual(c['style']['annotations'],[a[1]])
 def test_move_only_first_numeric_label_preserves_remaining_labels_and_values(self):
  config=p.merge_patch(self.base,{'style':{'point_labels':{'enabled':True}}});before=self.root/'labels_before';p.render(self.source,config,before)
  config=p.merge_patch(config,{'style':{'point_labels':{'overrides':[{'series':'curve:1','index':1,'offset':[12,6]}]}}})
  after=self.root/'labels_after';r=p.render(self.source,config,after);self.assertEqual(r['plot_data_sha256'],self.initial['plot_data_sha256'])
  a={e.get('id'):e for e in ET.parse(before/'figure.svg').getroot().iter() if e.get('id')};b={e.get('id'):e for e in ET.parse(after/'figure.svg').getroot().iter() if e.get('id')}
  self.assertNotEqual(ET.tostring(a['point_label_0']),ET.tostring(b['point_label_0']))
  for i in range(1,4):self.assertEqual(ET.tostring(a['point_label_'+str(i)]),ET.tostring(b['point_label_'+str(i)]))
  config=p.merge_patch(config,{'style':{'point_labels':{'overrides':[{'series':'curve:1','index':1,'color':'#ff0000'}]}}});self.assertEqual(config['style']['point_labels']['overrides'][0]['offset'],[12,6])
 def test_first_marker_black_keeps_curve_legend_and_other_three_markers(self):
  out,r=self.render({'style':{'point_styles':[{'series':'curve:1','point_indices':[1],'color':'#000000','marker_face':'#000000','marker_edge':'#000000'}]}})
  svg=ET.parse(out/'figure.svg').getroot();ids={e.get('id'):e for e in svg.iter() if e.get('id')};self.assertEqual(len([k for k in ids if k.startswith('curve_0_point_')]),3)
  self.assertIn('#000000',ET.tostring(ids['point_style_0_1']).decode());self.assertIn('#0072b2',ET.tostring(ids['curve_0']).decode().lower());self.assertIn('#0072b2',ET.tostring(ids['legend_symbol_0']).decode().lower())
  with zipfile.ZipFile(out/'figure.pptx') as z:self.assertIn('point_style_0_1',z.read('ppt/slides/slide1.xml').decode())
 def test_targeted_curve_reset_does_not_clear_other_settings(self):
  c=p.merge_patch(self.base,{'style':{'series_styles':{'curve:1':{'color':'#000000','line_pt':2}}}})
  c=p.merge_patch(c,{'style':{'series_styles':{'curve:1':{'color':None}}}});self.assertEqual(c['style']['series_styles']['curve:1'],{'line_pt':2})
 def test_legend_name_by_curve_selector_changes_printed_graph(self):
  out,r=self.render({'style':{'legend_labels':{'curve:1':'Renamed sample'}}});self.assertIn('Renamed sample',(out/'figure.svg').read_text());self.assertEqual(r['resolved_template']['series_catalog'][0]['display_label'],'Renamed sample')
 def test_custom_ticks_label_positions_typography_and_outside_legend(self):
  out,r=self.render({'style':{'xticks':[.1,.5,1,1.5],'xtick_labels':['A','B','C','D'],'xlabel':'Rate groups','xlabel_position':[.7,-.15],'title':'Custom title','title_position':[.5,1.08],'font_weight':'bold','font_style':'italic','label_color':'#123456','legend':'upper center','legend_bbox':[.5,-.19],'margins':[.18,.97,.34,.9]}})
  self.assertAlmostEqual(r['resolved_template']['geometry']['axes_bounds'][1],.34)
  svg=(out/'figure.svg').read_text();self.assertIn('>A<',svg);self.assertIn('#123456',svg)
 def test_log_axis_remains_native_editable_glyphs(self):
  out,r=self.render({'style':{'xscale':'log','xticks':None}})
  with zipfile.ZipFile(out/'figure.pptx') as z:self.assertGreater(len(ET.fromstring(z.read('ppt/slides/slide1.xml')).findall('.//a:t',NS)),10)
 def test_unknown_selector_and_out_of_bounds_point_report_reason(self):
  for patch,error in [({'style':{'series_styles':{'不存在':{'color':'#ff0000'}}}},'找不到'),({'style':{'annotations':[{'text':'bad','point_ref':{'series':'curve:1','index':100}}]}},'超出')]:
   with self.assertRaisesRegex(p.ValidationError,error):p.render(self.source,p.merge_patch(self.base,patch),self.root/(self._testMethodName+'_'+error))
 def test_scientific_basis_cannot_be_invented_by_free_edit(self):
  with self.assertRaises(p.ValidationError):p.render(self.source,p.merge_patch(self.base,{'capacity_unit':'mAh_g'}),self.root/'mass_blocked')
  with self.assertRaises(p.ValidationError):p.merge_patch(self.base,{'active_mass_g':.01})
 def test_project_pptx_uses_matching_code_data_and_byte_identical_reproduction(self):
  dst=self.root/'portable';bundle(self.root/'original',dst,['pptx']);m=json.loads((dst/'metadata/manifest.json').read_text());self.assertEqual(m['correspondence'][0]['native_renderer_sha256'],p.digest(dst/'code/native_pptx.py'));self.assertEqual(p.digest(dst/'data/plot_data.csv'),self.initial['plot_data_sha256'])
  result=subprocess.run([sys.executable,str(dst/'code/reproduce.py'),'--verify'],capture_output=True,text=True);self.assertEqual(result.returncode,0,result.stdout+result.stderr)
  report=json.loads((dst/'reproduced/verification.json').read_text());self.assertEqual(set(report['figures']),{'svg','pdf','png','pptx'});self.assertTrue(all(x['matches_original'] for x in report['figures'].values()))
  with (self.root/'original/figure.pptx').open('ab') as f:f.write(b'changed')
  with self.assertRaisesRegex(ValueError,'一致性'):images(self.root/'original',self.root/'bad',['pptx'])
if __name__=='__main__':unittest.main(verbosity=2)
