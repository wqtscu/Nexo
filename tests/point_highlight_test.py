import unittest,sys,tempfile,json,subprocess,xml.etree.ElementTree as ET
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import plot_engine as p
from exporter import bundle
NS='{http://www.w3.org/2000/svg}'
class PointHighlightTests(unittest.TestCase):
 def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.out=Path(self.tmp.name);self.src=ROOT/'resources/faraday_rate_curves.csv'
 def tearDown(self):self.tmp.cleanup()
 def config(self):return p.merge_patch(p.DEFAULT,{'plot_type':'rate','style':{'point_labels':{'enabled':True,'fields':['y']},'legend_styles':{'*':{'marker':'*','marker_pt':7,'line_style':'none'}},'point_highlights':[{'series':'LG_M50_cell02','point_indices':[3],'marker':'o','color':'#ff0000','size_pt':12,'line_pt':1.2,'label':'异常'}]}})
 def test_combined_request_exact_point_independent_ring_star_legend_and_portable_export(self):
  c=self.config();result=p.render(self.src,c,self.out/'marked');base=p.render(self.src,p.merge_patch(p.DEFAULT,{'plot_type':'rate'}),self.out/'base');self.assertEqual(result['plot_data_sha256'],base['plot_data_sha256'])
  tree=ET.parse(self.out/'marked/figure.svg');ids={e.get('id'):e for e in tree.iter() if e.get('id')}
  self.assertEqual(ids['point_highlight_0_0_point_1'].get('transform'),ids['curve_0_point_3'].get('transform'))
  self.assertIn('#ff0000',ids['point_highlight_0_0_point_1'].get('style'))
  self.assertEqual([e.text for e in ids['legend_text_1'].iter(NS+'text')],['异常'])
  self.assertIn('#ff0000',ET.tostring(ids['legend_symbol_1']).decode());self.assertNotEqual(ids['legend_symbol_0_point_1'].get('d'),ids['legend_symbol_1_point_1'].get('d'))
  self.assertEqual(len([k for k in ids if k.startswith('point_label_')]),4)
  self.assertFalse(any(e.tag in (NS+'image',NS+'use') for e in tree.iter()))
  bundle(self.out/'marked',self.out/'export',['svg','pdf','png']);r=subprocess.run([sys.executable,str(self.out/'export/code/reproduce.py'),'--verify'],capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stdout+r.stderr)
 def test_invalid_or_ambiguous_point_fails_without_guessing(self):
  c=self.config();c['style']['point_highlights'][0]['point_indices']=[5]
  with self.assertRaisesRegex(p.ValidationError,'超出'):p.render(self.src,c,self.out/'bad')
  c=self.config();c['style']['point_highlights'][0]['series']='missing'
  with self.assertRaisesRegex(p.ValidationError,'不存在'):p.render(self.src,c,self.out/'missing')
  c=self.config();c['derived_series']=[{'id':'scaled','label':'x2','source':'*','y_scale':2}]
  with self.assertRaisesRegex(p.ValidationError,'多条'):p.render(self.src,c,self.out/'ambiguous')
 def test_circle_can_select_derived_series_and_many_points_by_real_indices(self):
  c=self.config();c['derived_series']=[{'id':'scaled','label':'x2','source':'*','y_scale':2}];c['style']['point_highlights'][0].update(series='scaled',point_indices=[1,3]);p.render(self.src,c,self.out/'derived');ids={e.get('id'):e for e in ET.parse(self.out/'derived/figure.svg').iter() if e.get('id')};self.assertEqual(ids['point_highlight_0_0_point_2'].get('transform'),ids['curve_1_point_3'].get('transform'))
 def test_invalid_marker_index_and_executable_payload_rejected(self):
  for patch in [{'style':{'marker':'star'}},{'style':{'point_highlights':[{'series':'*','point_indices':[0]}]}},{'style':{'point_highlights':[{'series':'*','point_indices':[3],'code':'eval'}]}}]:
   with self.assertRaises(p.ValidationError):p.merge_patch(p.DEFAULT,patch)
if __name__=='__main__':unittest.main(verbosity=2)
