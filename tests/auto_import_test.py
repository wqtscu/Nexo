"""Deterministic battery import conversions, synthetic fixtures only."""
import unittest,tempfile,sys,csv,copy
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import worker,plot_engine as p
class AutomaticImportTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
 def tearDown(self):self.temp.cleanup()
 def src(self,text,name='test.csv'):
  file=self.root/name;file.write_text(text,encoding='utf-8');return file
 def imp(self,src,kind,mapping,**kwargs):
  meta=dict(id='synthetic-test',kind=kind,source_url='Synthetic unit test',license='CC0',capabilities={'timeseries':['gcd'],'cycling_summary':['cycling'],'cv':['cv'],'eis':['nyquist']}[kind])
  meta.update(kwargs.pop('metadata',{}));result=worker.run(dict(action='import',path=str(src),target=str(self.root/'converted'),mapping=mapping,metadata=meta,**kwargs));return p.load_data(result['path'])
 def test_summary_capacity_and_energy_conversion_and_no_implicit_ce(self):
  file=self.src('Cycle,Qd (Ah),Qc (Ah),Ed (mWh)\n0,.9,1,3000\n1,.8,.95,2500\n');rows,meta,fields=self.imp(file,'cycling_summary',{'cycle_index':'Cycle','discharge_capacity_mAh':'Qd (Ah)','charge_capacity_mAh':'Qc (Ah)','discharge_energy_Wh':'Ed (mWh)'},capacity_unit='Ah',energy_units={'discharge_energy_Wh':'mWh'});self.assertEqual(rows[0]['discharge_capacity_mAh'],900);self.assertEqual(rows[0]['discharge_energy_Wh'],3);self.assertNotIn('coulombic_efficiency',p.capabilities(meta,fields));self.assertIn('energy',p.capabilities(meta,fields))
 def timeseries(self,name='test.csv',time='0\n',clock=False):
  file=self.src('Cycle,Step,Status,Time,Voltage,Capacity\n1,1,恒流放电,00:01:00,4200,0\n1,1,恒流放电,00:01:30,4000,.01\n1,2,静置,00:01:40,3900,.01\n1,2,静置,00:01:50,3900,.01\n',name)
  mapping=dict(zip(['cycle_index','segment_id','phase','control','segment_time_s','voltage_V','capacity_mAh'],['Cycle','Step','Status','Status','Time','Voltage','Capacity']));mapping['test_time_s']='Time';return file,mapping
 def test_global_hms_clock_preserved_and_missing_current_blocks_gcd(self):
  file,mapping=self.timeseries();rows,meta,fields=self.imp(file,'timeseries',mapping,capacity_unit='Ah',voltage_unit='mV',time_unit='hms',phase_values={'恒流放电':'discharge','静置':'rest'},control_values={'恒流放电':'CC','静置':'rest'},global_time_source=True)
  self.assertEqual([r['segment_time_s'] for r in rows],[0,30,0,10]);self.assertEqual([float(r['test_time_s']) for r in rows],[60,90,100,110]);self.assertEqual(rows[1]['capacity_mAh'],10);self.assertEqual(rows[0]['voltage_V'],4.2);self.assertNotIn('current_time',p.capabilities(meta,fields));pts,*_=p.compute(rows,meta,p.merge_patch(p.DEFAULT,{'plot_type':'voltage_time'}));self.assertEqual(len(pts),2);self.assertNotIn('gcd',p.capabilities(meta,fields))
  with self.assertRaises(p.ValidationError):p.compute(rows,meta,p.merge_patch(p.DEFAULT,{'plot_type':'gcd'}))
 def test_backward_global_clock_rejected_without_sorting(self):
  file,mapping=self.timeseries();file.write_text(file.read_text().replace('00:01:40','00:00:40').replace('00:01:50','00:00:50'))
  with self.assertRaisesRegex(p.ValidationError,'全局时间倒退'):self.imp(file,'timeseries',mapping,capacity_unit='Ah',voltage_unit='mV',time_unit='hms',phase_values={'恒流放电':'discharge','静置':'rest'},control_values={'恒流放电':'CC','静置':'rest'},global_time_source=True)
 def test_voltage_current_milliseconds_converted_exactly(self):
  file=self.src('cycle,step,phase,mode,t,v,q,i\n1,1,discharge,CC,0,4200,0,-500\n1,1,discharge,CC,1000,4000,.01,-500\n');m=dict(zip(['cycle_index','segment_id','phase','control','segment_time_s','voltage_V','capacity_mAh','current_A'],['cycle','step','phase','mode','t','v','q','i']));rows,*_=self.imp(file,'timeseries',m,time_unit='ms',current_unit='mA',voltage_unit='mV',capacity_unit='Ah');self.assertEqual(rows[1]['segment_time_s'],1);self.assertEqual(rows[0]['current_A'],-.5);self.assertEqual(rows[1]['voltage_V'],4)
 def test_eis_units_and_signed_imaginary(self):
  file=self.src('freq,Zreal,Zimag\n.1,3000,-4000\n');rows,meta,_=self.imp(file,'eis',{'frequency_Hz':'freq','z_real_Ohm':'Zreal','z_imag_Ohm':'Zimag'},frequency_unit='kHz',impedance_units={'z_real_Ohm':'mOhm','z_imag_Ohm':'mOhm'},metadata={'imaginary_convention':'signed'});self.assertEqual(rows[0]['frequency_Hz'],100);self.assertEqual(rows[0]['z_imag_Ohm'],-4);pts,*_=p.compute(rows,meta,p.merge_patch(p.DEFAULT,{'plot_type':'nyquist'}));self.assertEqual((pts[0]['x'],pts[0]['y']),(3,4))
 def test_cv_acquisition_order(self):
  file=self.src('V (mV),I (uA)\n0,0\n1000,100\n500,-50\n','cyclic_voltammetry.csv');rows,meta,_=self.imp(file,'cv',{'voltage_V':'V (mV)','current_A':'I (uA)'},voltage_unit='mV',current_unit='uA');pts,*_=p.compute(rows,meta,p.merge_patch(p.DEFAULT,{'plot_type':'cv'}));self.assertEqual([r['x'] for r in pts],[0,1,.5]);self.assertAlmostEqual(pts[1]['y'],.0001)
 def test_source_specific_capacity_is_kept_and_absolute_conversion_is_rejected(self):
  file=self.src('Cycle,Qd (mAh/g)\n1,160\n2,158\n');rows,m,fields=self.imp(file,'cycling_summary',{'cycle_index':'Cycle','discharge_capacity_mAh':'Qd (mAh/g)'},capacity_unit='mAh/g',metadata={'capacity_basis':'recorded_mAh_g','capacity_origin':'Explicit source unit mAh/g'})
  self.assertIn('discharge_capacity_mAh_g',fields);self.assertNotIn('discharge_capacity_mAh',fields)
  pts,*_=p.compute(rows,m,p.merge_patch(p.DEFAULT,{'capacity_unit':'mAh_g'}));self.assertEqual([r['y'] for r in pts],[160,158])
  with self.assertRaises(p.ValidationError):p.compute(rows,m,p.DEFAULT)
 def test_missing_required_values_and_duplicate_cycles_are_rejected(self):
  file=self.src('cycle,q\n0,900\n0,800\n');
  with self.assertRaisesRegex(p.ValidationError,'重复'):self.imp(file,'cycling_summary',{'cycle_index':'cycle','discharge_capacity_mAh':'q'})
if __name__=='__main__':unittest.main(verbosity=2)
