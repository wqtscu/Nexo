import copy,csv,json,sys,tempfile,unittest,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import plot_engine as p
import template_fill
class ReplicaTests(unittest.TestCase):
 def sample(self,name):return p.load_data(ROOT/f'resources/samples/{name}.csv')
 def config(self,id):return json.loads((ROOT/f'resources/recipes/{id}.json').read_text())['config']
 def test_source_specific_values_are_not_guessed(self):
  rows,m,fields=self.sample('binder_cycling');self.assertIsNone(m['active_mass_g'])
  pts,*_=p.compute(rows,m,p.merge_patch(p.DEFAULT,{'capacity_unit':'mAh_g'}));self.assertEqual(pts[0]['y'],rows[0]['discharge_capacity_mAh_g'])
  for unit in ['mAh','Ah']:
   with self.assertRaises(p.ValidationError):p.compute(rows,m,p.merge_patch(p.DEFAULT,{'capacity_unit':unit}))
 def test_specific_pair_context_and_efficiency_are_consistent(self):
  rows,m,fields=self.sample('binder_paired_specific');self.assertIn('cycling_ce',p.dataset_context(m,fields,rows)['capabilities'])
  pts,*_=p.compute(rows,m,self.config('am_2026_cycling'));self.assertEqual(len(pts),92)
  self.assertAlmostEqual(pts[1]['y'],100*rows[0]['discharge_capacity_mAh_g']/rows[0]['charge_capacity_mAh_g'])
  self.assertGreater(max(x['y'] for x in pts if x['axis']=='right'),100)
 def test_rate_blocks_and_sparse_ce(self):
  rows,m,fields=self.sample('binder_rate');c=self.config('am_2025_rate');pts,*_=p.compute(rows,m,c)
  self.assertEqual([r['rate_C'] for r in rows[:40]],[r for r in [.1,.2,.5,1,2,4,6,.2] for _ in range(5)])
  self.assertEqual(sum(x.get('axis')=='right' for x in pts),46)
  for mutation in [{'recorded_rate_C':False},{'efficiency_definition':None}]:
   with self.assertRaises(p.ValidationError):p.compute(rows,{**m,**mutation},c)
  with self.assertRaises(p.ValidationError):p.compute(rows,m,p.merge_patch(c,{'rate_axis':'A'}))
 def test_untimed_gcd_has_no_fabricated_current(self):
  rows,m,fields=self.sample('binder_gcd');self.assertNotIn('segment_time_s',fields);self.assertNotIn('current_A',fields)
  self.assertNotIn('current_time',p.dataset_context(m,fields,rows)['capabilities'])
  pts,*_=p.compute(rows,m,self.config('am_2026_gcd'));self.assertTrue(pts)
  with tempfile.TemporaryDirectory() as d:
   file=Path(d)/'source.csv';file.write_bytes((ROOT/'resources/samples/binder_gcd.csv').read_bytes());bad={**m,'cc_protocol_source':None}
   file.with_suffix('.metadata.json').write_text(json.dumps(bad))
   with self.assertRaises(p.ValidationError):p.load_data(file)
 def test_cv_unit_conversion_is_exact(self):
  rows,m,_=self.sample('binder_cv');base=self.config('am_2026_cv');points,x,y,*_=p.compute(rows,m,base);self.assertEqual(points[0]['y'],rows[0]['current_A']*1000);self.assertEqual(y,'Current (mA)')
  points,*_=p.compute(rows,m,p.merge_patch(base,{'current_unit':'uA'}));self.assertEqual(points[0]['y'],rows[0]['current_A']*1e6)
 def test_fill_keeps_physical_geometry_and_replaces_scientific_units(self):
  c=self.config('nature_2025_rate');out=template_fill.fill(ROOT/'resources/faraday_rate_curves.csv',None,c)
  for key in ['width_mm','height_mm','margins','font_pt','spine_pt','palette_colors','marker']:
   self.assertEqual(c['style'][key],out['style'][key])
  self.assertEqual(out['capacity_unit'],'mAh');self.assertEqual(out['cells'],[]);self.assertEqual(out['style']['xlabel'],None)
  self.assertEqual([a['text'] for a in out['style']['annotations']],['b'])
  pts,*_=p.compute(*p.load_data(ROOT/'resources/faraday_rate_curves.csv')[:2],out);self.assertEqual(len(pts),4);self.assertGreater(out['style']['xlim'][1],max(q['x'] for q in pts));self.assertIsNone(out['style']['ylabel_position'])
 def test_fill_incompatible_data_does_not_change_original(self):
  c=self.config('am_2026_cycling');before=copy.deepcopy(c)
  with self.assertRaises(p.ValidationError):template_fill.fill(ROOT/'resources/samples/binder_cv.csv',None,c)
  self.assertEqual(c,before)
 def test_lgm50_energy_uses_source_accumulators(self):
  rows,m,fields=self.sample('lgm50_paired');pts,*_=p.compute(rows,m,self.config('electrochem_energy'))
  self.assertEqual([q['y'] for q in pts],[r['discharge_energy_Wh'] for r in rows]);self.assertEqual(len(pts),4)
  self.assertTrue(all(int(r['charge_source_cycle'])+1==r['cycle_index'] for r in rows))
 def test_small_rotated_labels_preserve_scientific_points(self):
  rows,m,_=self.sample('binder_rate');c=self.config('nature_2025_rate');updated=p.merge_patch(c,{'style':{'point_labels':{'enabled':True,'font_pt':3.5,'rotation':90,'offset':[0,-6]}}})
  self.assertEqual(p.compute(rows,m,c)[0],p.compute(rows,m,updated)[0])
  with tempfile.TemporaryDirectory() as d:
   p.render(ROOT/'resources/samples/binder_rate.csv',updated,Path(d)/'labels')
   self.assertIn('0.1 C',(Path(d)/'labels/figure.svg').read_text())
 def test_native_elements_and_log_tick_text(self):
  with tempfile.TemporaryDirectory() as d:
   d=str(Path(d)/'render');c=self.config('electrochem_bode_magnitude');p.render(ROOT/'resources/samples/keysight_eis.csv',c,Path(d))
   svg=(Path(d)/'figure.svg').read_text();self.assertNotIn('mathdefault',svg);self.assertNotIn('<image',svg);self.assertNotIn('<use',svg)
   with zipfile.ZipFile(Path(d)/'figure.pptx') as z:
    slide=z.read('ppt/slides/slide1.xml');self.assertNotIn(b'<p:pic',slide);self.assertIn(b'<a:t>',slide);self.assertIn(b'<a:custGeom',slide)
 def test_catalog_only_verified_samples_and_disclosed_fidelity(self):
  catalog=json.loads((ROOT/'resources/template-catalog.json').read_text());self.assertEqual(len(catalog['items']),23)
  for i in catalog['items']:
   recipe=json.loads((ROOT/'resources/recipes'/i['recipe']).read_text());self.assertTrue((ROOT/'resources'/recipe['sample']).is_file());self.assertIn('font_substitution',recipe['reference'])
   if i['journal']=='Nature':self.assertEqual(i['scope'],'Nature main')
  self.assertFalse((ROOT/'resources/samples/binder_paired.csv').exists())
if __name__=='__main__':unittest.main()
