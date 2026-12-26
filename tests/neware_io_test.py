import os,copy,csv,json,sys,tempfile,unittest,zipfile,socket,subprocess
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import neware_io as n,table_io,plot_engine as p,lab_parsers,lab_store
BUILD=ROOT/'build/neware-tests';BUILD.mkdir(parents=True,exist_ok=True)

def record(index,phase,step,cycle,cap,closed=1,source='recorded'):
 return dict(source_row=index,cell_id='Fixture',cycle_index=cycle,segment_id=str(step),phase=phase,control='CV' if step==2 else 'CC',capacity_mAh=cap,energy_Wh=cap*.004,step_closed=closed,capacity_source=source,current_A=.01)

class NewareUnitTests(unittest.TestCase):
 def test_current_labels_are_grouped_without_modifying_measurements(self):
  from visualizer import rate_annotation_blocks
  points=[{'series':'cell','rate_value':r,'x':i,'y':1} for i,r in enumerate([.000053,.000053001,.000107,.000107001])]
  original=copy.deepcopy(points);labels=rate_annotation_blocks(points,'A')
  self.assertEqual([r['text'] for r in labels],['≈0.053 mA','≈0.107 mA']);self.assertEqual(points,original)
  self.assertEqual(len(rate_annotation_blocks([dict(p,axis='right') for p in points],'A')),0)
 def test_summaries_sum_terminal_steps_not_all_rows_or_last_only(self):
  rows=[record(1,'charge',1,1,1),record(2,'charge',1,1,10),record(3,'charge',2,1,2),record(4,'discharge',3,1,9)]
  got,excluded=n.summarize(rows);self.assertFalse(excluded);self.assertEqual(got[0]['charge_capacity_mAh'],12);self.assertEqual(got[0]['discharge_capacity_mAh'],9)
  rows[-1]['step_closed']=0;self.assertFalse(n.summarize(rows)[0])
  rows[-1]['step_closed']=1;rows[-1]['capacity_source']='reader_reconstructed';self.assertFalse(n.summarize(rows)[0])
  rows[-1]['capacity_source']='recorded';rows[1]['capacity_mAh']=.5;self.assertFalse(n.summarize(rows)[0])
 def test_leading_discharge_and_unsupported_zip_are_not_guessed(self):
  self.assertFalse(n.summarize([record(1,'discharge',1,1,9)])[0])
  with tempfile.TemporaryDirectory(dir=BUILD) as d:
   f=Path(d)/'bad.ndax'
   for entries in [{'../data.ndc':b'0'*64,'data.ndc':b'0'*64},{'data.ndc':b'0'*64,'Step.xml':b'<!DOCTYPE a [<!ENTITY x "x">]><a>&x;</a>'}]:
    with zipfile.ZipFile(f,'w') as z:
     for name,content in entries.items():z.writestr(name,content)
    with self.assertRaises(ValueError):n.preflight(f)
   f.write_bytes(b'not-a-zip-document')
   with self.assertRaisesRegex(ValueError,'损坏'):n.preflight(f)

MEASUREMENTS=Path(os.environ.get('NEXO_TEST_DATA', ROOT/'test-data'))/'电化学数据'

@unittest.skipUnless(MEASUREMENTS.is_dir(),'Private Neware acceptance data is not distributed')
class NewareActualTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.file=next(MEASUREMENTS.glob('HE-20241125-rate-1_25-4*'))
  cls.rows,cls.fields,cls.meta=n.read(cls.file)
 def test_all_actual_inputs_offline_and_original_hashes(self):
  files=sorted(MEASUREMENTS.glob('*.ndax'));self.assertEqual(len(files),9)
  before={f.name:n.digest(f) for f in files};total=0
  with patch.object(socket.socket,'connect',side_effect=AssertionError('No networking allowed')):
   for file in files:
    rows,fields,meta=n.read(file);total+=len(rows)
    self.assertEqual(meta['original_sha256'],before[file.name]);self.assertIn('source_cycle_index',fields)
    self.assertIsNone(meta['active_mass_g']);self.assertIsNone(meta['rate_reference_A'])
    self.assertTrue(all(b['test_time_s']>=a['test_time_s'] for a,b in zip(rows,rows[1:])))
    if len(rows)==12:self.assertEqual(meta['capabilities'],['voltage_time','current_time'])
  self.assertEqual(total,117663)
  self.assertEqual(before,{f.name:n.digest(f) for f in files})
 def test_normalization_cycle_endpoint_reconstruction_and_blocked_units(self):
  import NewareNDA
  source=NewareNDA.read(str(self.file),software_cycle_number=False,log_level='ERROR')
  for actual,original in zip(self.rows,source.to_dict('records')):
   self.assertEqual(actual['source_row'],original['Index']);self.assertEqual(actual['source_cycle_index'],original['Cycle'])
   self.assertAlmostEqual(actual['current_A']*1000,original['Current(mA)']);self.assertEqual(actual['voltage_V'],original['Voltage'])
  summary,excluded=n.summarize(self.rows);self.assertEqual(len(summary),22);self.assertEqual(self.meta['neware']['reconstructed_rows'],1641);self.assertTrue(excluded)
  for row in summary:
   step_ends={r['segment_id']:r for r in self.rows if r['cycle_index']==row['cycle_index'] and r['phase']=='discharge'}
   self.assertAlmostEqual(row['discharge_capacity_mAh'],sum(r['capacity_mAh'] for r in step_ends.values()))
  with self.assertRaisesRegex(ValueError,'质量'):p.compute(self.rows,self.meta,p.merge_patch(p.DEFAULT,{'plot_type':'cycling','capacity_unit':'mAh_g'}))
  with self.assertRaisesRegex(ValueError,'倍率定义'):p.compute(self.rows,self.meta,p.merge_patch(p.DEFAULT,{'plot_type':'rate','rate_axis':'C'}))
 def test_import_archive_uppercase_and_project_metadata_survive(self):
  with tempfile.TemporaryDirectory(dir=BUILD) as d:
   folder=Path(d);upper=folder/'Source.NDAX';upper.write_bytes(self.file.read_bytes())
   imported=table_io.import_table({'path':str(upper),'target':str(folder/'data')});self.assertIn('cycling_ce',imported['context']['capabilities'])
   self.assertEqual(n.digest(folder/'data/original.ndax'),n.digest(upper))
   store=lab_store.Store(folder/'lab')
   try:
    with store.db:
     pr=store.put('project',{'name':'Test'},None);op=store.put('operation',{'name':'Rate run'},pr['id'])
     item=store.import_file(pr['id'],upper);self.assertIn('neware-adapter',item['dataset']['payload']['parser'])
     store.load(item['dataset']['id'],pr['id'])
     import lab_notebook
     link=lab_notebook.link_file(store,pr['id'],op['id'],item['dataset']['id'],'Actual NDAX fixture')
     from lab_analysis import calculate
     from lab_export import export
     analysis=calculate(store,pr['id'],{'record_link_ids':[link['id']],'x':'source_row','y':'voltage_V','at_x':1})
     target=folder/'replay';export(store,pr['id'],analysis['id'],target)
     self.assertTrue((target/'code/neware_io.py').is_file());self.assertIn('NewareNDA==', (target/'code/requirements.txt').read_text())
     replay=subprocess.run([sys.executable,str(target/'code/lab_replay.py')],capture_output=True,text=True)
     self.assertEqual(replay.returncode,0,replay.stderr);self.assertTrue(json.loads(replay.stdout)['matches'])
     exported=lab_notebook.run(store,'notebook_canvas_files',{'project_id':pr['id'],'dataset_ids':[item['dataset']['id']]})['files'][0]
     reimported=table_io.import_table({'path':exported['path'],'target':str(folder/'attached')})
     self.assertIn('cycling_ce',reimported['context']['capabilities']);self.assertEqual(reimported['meta']['original_sha256'],n.digest(upper))
     self.assertNotIn('original_file',reimported['meta']);self.assertEqual(reimported['meta']['normalized_snapshot_sha256'],n.digest(folder/'attached/original.csv'))
   finally:store.db.close()

if __name__=='__main__':unittest.main()
