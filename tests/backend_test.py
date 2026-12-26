import sys,unittest,copy,json,tempfile
from hashlib import sha256
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import plot_engine as p
import worker
ROOT=Path(__file__).resolve().parents[1]
class BackendTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.fa=p.load_data(ROOT/'resources/faraday_rate_curves.csv');cls.cycling=p.load_data(ROOT/'resources/samples/binder_cycling.csv')
 def config(self,**kw):return p.merge_patch(p.DEFAULT,kw)
 def test_export_dependency_pins_and_engine_identity_match_the_release(self):
  backend=ROOT/'backend'
  release=set((ROOT/'requirements-verified.txt').read_text().splitlines())
  pins=(backend/'visualization_requirements.txt').read_text().splitlines()
  self.assertIn('pillow', [pin.split('==')[0] for pin in pins])
  for pin in pins:
   self.assertIn(pin,release)
  hashes=json.loads((backend/'engine_identity.json').read_text())['source_sha256']
  for name,expected in hashes.items():
   with self.subTest(source=name):
    self.assertEqual(sha256((backend/name).read_bytes()).hexdigest(),expected)
 def test_rate_values(self):
  pts,*_=p.compute(*self.fa[:2],self.config(plot_type='rate'));self.assertEqual([r['cycle_index'] for r in pts],[2,3,4,5]);self.assertEqual([r['x'] for r in pts],[.1,.5,1,1.5]);self.assertAlmostEqual(pts[0]['y'],4997.76,2)
 def test_mass_cannot_be_invented(self):
  with self.assertRaises(p.ValidationError):p.compute(*self.fa[:2],self.config(plot_type='rate',capacity_unit='mAh_g'))
  with self.assertRaises(p.ValidationError):self.config(active_mass_g=1)
 def test_missing_rate_definition(self):
  rows,meta,_=self.fa;meta=copy.deepcopy(meta);meta['rate_reference_A']=None
  with self.assertRaises(p.ValidationError):p.compute(rows,meta,self.config(plot_type='rate'))
  points,*_=p.compute(rows,meta,self.config(plot_type='rate',rate_axis='A'));self.assertAlmostEqual(points[0]['x'],.5,2)
 def test_gcd_cc_only(self):
  pts,*_=p.compute(*self.fa[:2],self.config(plot_type='gcd',cycles=[2]));self.assertEqual({r['segment_id'] for r in pts},{'7','9'});self.assertEqual({r['phase'] for r in pts},{'charge','discharge'})
 def test_cycling_and_retention(self):
  baseline=160.65725146766002
  pts,*_=p.compute(*self.cycling[:2],self.config(plot_type='cycling',capacity_unit='mAh_g',cells=['CPC'],cycles=[1]));self.assertAlmostEqual(pts[0]['y'],baseline)
  pts,*_=p.compute(*self.cycling[:2],self.config(plot_type='cycling',capacity_unit='mAh_g',cells=['CPC'],cycles=[2],reference_cycle=1,y_mode='retention'));self.assertAlmostEqual(pts[0]['y'],162.30404133523425/baseline*100)

 def test_config_boundaries(self):
  for k in [{'style':{'line_pt':float('nan')}},{'style':{'ylim':[4,2]}},{'cycles':[True]},{'style':{'palette':[]}}]:
   with self.assertRaises(p.ValidationError):self.config(**k)
 def test_csv_mapping_unit_conversion(self):
  with tempfile.TemporaryDirectory() as d:
   src=Path(d)/'src.csv';src.write_text('圈数,容量\n0,0.7\n1,0.69\n');meta={'id':'test','kind':'cycling_summary','source_url':'test fixture','license':'test','capabilities':['cycling']}
   value=worker.run({'action':'import','path':str(src),'target':str(Path(d)/'import'),'mapping':{'cycle_index':'圈数','discharge_capacity_mAh':'容量'},'metadata':meta,'capacity_unit':'Ah'})
   rows,*_=p.load_data(value['path']);self.assertEqual(rows[0]['discharge_capacity_mAh'],700)
 def test_current_time_conversion_and_direction_mapping(self):
  with tempfile.TemporaryDirectory() as d:
   src=Path(d)/'src.csv';src.write_text('c,s,p,m,t,v,q,i\n2,1,放电,恒流,0,4,0,-500\n2,1,放电,恒流,1000,3.9,0.1,-500\n');meta={'id':'test','kind':'timeseries','source_url':'test fixture','license':'test','capabilities':['gcd']}
   m=dict(zip(['cycle_index','segment_id','phase','control','segment_time_s','voltage_V','capacity_mAh','current_A'],['c','s','p','m','t','v','q','i']))
   value=worker.run({'action':'import','path':str(src),'target':str(Path(d)/'import'),'mapping':m,'metadata':meta,'current_unit':'mA','time_unit':'ms','discharge_label':'放电','cc_label':'恒流'})
   rows,*_=p.load_data(value['path']);self.assertEqual(rows[1]['segment_time_s'],1);self.assertEqual(rows[0]['current_A'],-.5)
 def test_display_label_patch_preserves_values(self):
  src=ROOT/'resources/faraday_rate_curves.csv';base=self.config(plot_type='gcd',cycles=[2]);renamed=p.merge_patch(base,{'style':{'legend_labels':{'*':'样品 ABC'}}})
  self.assertEqual(p.compute(*self.fa[:2],base)[0],p.compute(*self.fa[:2],renamed)[0])
  with tempfile.TemporaryDirectory() as d:
   p.render(src,renamed,Path(d)/'labeled');self.assertIn('样品 ABC',(Path(d)/'labeled/figure.svg').read_text())
  with self.assertRaises(p.ValidationError):self.config(style={'legend_labels':{'*':'bad\nlabel'}})
 def test_time_reversal_rejected(self):
  with tempfile.TemporaryDirectory() as d:
   src=Path(d)/'bad.csv';src.write_text('cell_id,cycle_index,segment_id,phase,control,segment_time_s,voltage_V,capacity_mAh,current_A\nX,2,1,discharge,CC,2,4,0,-1\nX,2,1,discharge,CC,1,3.9,1,-1\n');src.with_suffix('.metadata.json').write_text(json.dumps(self.fa[1]))
   with self.assertRaises(p.ValidationError):p.load_data(src)
 def test_render_and_style_preserves_data(self):
  with tempfile.TemporaryDirectory() as d:
   src=ROOT/'resources/faraday_rate_curves.csv';config=self.config(plot_type='rate',template='am_clear',capacity_unit='Ah');a=p.render(src,config,Path(d)/'v1');b=p.render(src,p.merge_patch(config,{'style':{'line_pt':1.1}}),Path(d)/'v2',parent_project=Path(d)/'v1/project.json')
   self.assertEqual(a['plot_data_sha256'],b['plot_data_sha256']);self.assertNotEqual(p.digest(Path(d)/'v1/figure.svg'),p.digest(Path(d)/'v2/figure.svg'));self.assertIn('<text',(Path(d)/'v1/figure.svg').read_text())
if __name__=='__main__':unittest.main(verbosity=2)
