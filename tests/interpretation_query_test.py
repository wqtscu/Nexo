import copy,json,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import interpretation_query as q
import research_engine as r
from interpretation_test import snapshot,config,PUBLIC

class Queries(unittest.TestCase):
 def setUp(self):
  self.rows=[{'x':i,'y':2*i,'group':'A' if i<4 else 'B'} for i in range(1,7)]+[{'x':'','y':9,'group':'A'}]
  self.fields=['x','y','group']
  self.query={'source_id':'public-0','method':'summary','columns':['y'],'group_by':'group','filters':[]}
 def test_summary_complete_case_and_filter(self):
  original=copy.deepcopy(self.rows);v=q.calculate(self.rows,self.fields,self.query,'dataset')
  self.assertEqual([g['n'] for g in v['groups']],[4,3]);self.assertAlmostEqual(v['groups'][0]['fields'][0]['mean'],5.25)
  v=q.calculate(self.rows,self.fields,{**self.query,'columns':['x','y'],'filters':[{'column':'group','op':'eq','value':'A'}]},'dataset')
  self.assertEqual(v['used_rows'],3);self.assertEqual(v['missing_rows'],1);self.assertEqual(v['groups'][0]['fields'][1]['mean'],4);self.assertEqual(original,self.rows)
 def test_pearson_and_invalid_requests(self):
  v=q.calculate(self.rows,self.fields,{**self.query,'method':'pearson','columns':['x','y']},'dataset')
  self.assertAlmostEqual(v['groups'][0]['coefficients'][0]['r'],1)
  for patch in [{'method':'eval'},{'columns':['temperature']},{'code':'pass'},{'filters':[{'column':'group','op':'regex','value':'A'}]}]:
   with self.assertRaises(ValueError):q.calculate(self.rows,self.fields,{**self.query,**patch},'dataset')
  with self.assertRaises(ValueError):q.calculate([{'x':1,'y':2}]*4,['x','y'],{**self.query,'method':'pearson','columns':['x','y'],'group_by':None},'dataset')
 def test_current_figure_snapshot_filters_and_whole_data_differ(self):
  with tempfile.TemporaryDirectory() as tmp:
   cfg=config('scatter');cfg['filters']=[{'column':'species','op':'eq','value':'setosa'}]
   root=Path(tmp)/'snapshot';snapshot(root,cfg=cfg)
   query={**self.query,'columns':['petal_length_cm'],'group_by':'species'}
   before={p.name:p.read_bytes() for p in root.iterdir()}
   v=r.interpret({'artifact':str(root),'query':query});step=v['sources'][0]['steps'][0]
   self.assertEqual(step['used_rows'],50);self.assertEqual(len(step['groups']),1);self.assertAlmostEqual(step['groups'][0]['fields'][0]['mean'],1.462)
   self.assertTrue(v['sources'][0]['query_catalog']['fields'])
   query['source_id']='wrong'
   with self.assertRaises(ValueError):r.interpret({'artifact':str(root),'query':query})
   self.assertEqual(before,{p.name:p.read_bytes() for p in root.iterdir()})
 def test_local_fits_reproduce_observations_and_preserve_counts(self):
  rows=[{'x':i,'y':3+2*i+i*i} for i in range(-2,3)]+[{'x':'','y':8}]
  query={**self.query,'columns':['x','y'],'group_by':None}
  linear=q.calculate(rows,['x','y'],{**query,'method':'linear_fit'},'dataset')
  quadratic=q.calculate(rows,['x','y'],{**query,'method':'quadratic_fit'},'dataset')
  f=quadratic['groups'][0]['fit']
  self.assertEqual((quadratic['used_rows'],quadratic['missing_rows'],f['residual_df']),(5,1,2))
  self.assertAlmostEqual(f['b0'],3);self.assertAlmostEqual(f['b1'],4);self.assertAlmostEqual(f['b2'],4)
  self.assertAlmostEqual(f['rmse'],0);self.assertAlmostEqual(f['r_squared'],1)
  self.assertGreater(linear['groups'][0]['fit']['rmse'],f['rmse'])
  self.assertTrue(quadratic['fit_performed']);self.assertFalse(quadratic['inference_performed'])
  self.assertEqual(f['validation']['status'],'insufficient_rows')
  with self.assertRaises(ValueError):q.calculate(rows[:3],['x','y'],{**query,'method':'quadratic_fit'},'dataset')
  json.dumps(quadratic,allow_nan=False)
 def test_fit_holdout_and_explicit_units_survive_worker_report(self):
  with tempfile.TemporaryDirectory() as tmp:
   file=Path(tmp)/'fit.csv'
   file.write_text('x,y\n'+''.join(f'{x},{3+2*x+x*x}\n' for x in range(1,21)))
   file.with_suffix('.metadata.json').write_text(json.dumps({'id':'fit','field_units':{'x':'s','y':'m'}}))
   query={**self.query,'source_id':'fit','method':'quadratic_fit','columns':['x','y'],'group_by':None}
   report=r.interpret({'path':str(file),'query':query})
   result=report['sources'][0]['steps'][0]['groups'][0]['fit']
   self.assertEqual((result['x_unit'],result['coefficient_unit']),('s','m'))
   self.assertEqual(result['validation']['status'],'computed')
   self.assertEqual((result['validation']['folds'],result['validation']['rows']),(5,20))
   self.assertAlmostEqual(result['validation']['rmse'],0)
 def test_dataset_query_correlations_survive_serialization(self):
  file=PUBLIC/'penguins.csv';base=r.interpret({'path':str(file)});sid=base['sources'][0]['dataset_id']
  v=r.interpret({'path':str(file),'query':{'source_id':sid,'method':'pearson','columns':['flipper_length_mm','body_mass_g'],'group_by':'species','filters':[]}})
  self.assertEqual([g['n'] for g in v['sources'][0]['steps'][0]['groups']],[151,123,68])
  self.assertTrue(all('coefficients' in g for g in v['sources'][0]['steps'][0]['groups']))
  json.dumps(v,allow_nan=False)

if __name__=='__main__':unittest.main()
