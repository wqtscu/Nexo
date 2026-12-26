import unittest,tempfile,copy,csv,json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import plot_engine as p
import worker
class ExtendedTests(unittest.TestCase):
 def setUp(self):
  self.base=copy.deepcopy(p.DEFAULT)
  self.rows=[dict(cell_id='A',cycle_index=0,segment_id='1',phase='charge',control='CC',segment_time_s=i,capacity_mAh=i,voltage_V=2+i,current_A=1) for i in range(3)]
  self.meta=dict(id='test',kind='timeseries',source_url='synthetic unit test',license='CC0',capabilities=['gcd'],warnings=[])
 def points(self,kind,rows=None,meta=None):
  c=copy.deepcopy(self.base);c['plot_type']=kind;return p.compute(rows or self.rows,meta or self.meta,c)
 def test_adjacent_derivatives_known_slope(self):
  for kind in ('dqdv','dvdq'):
   out,*_=self.points(kind);self.assertEqual([r['y'] for r in out],[1,1])
 def test_duplicate_denominators_reported(self):
  rows=copy.deepcopy(self.rows);rows[1]['voltage_V']=2;out,_,_,warnings=self.points('dqdv',rows);self.assertEqual(len(out),1);self.assertIn('1 adjacent pairs',warnings[-1])
 def test_time_curves_use_recorded_values(self):
  out,*_=self.points('voltage_time');self.assertEqual([x['y'] for x in out],[2,3,4]);out,*_=self.points('current_time');self.assertEqual([x['y'] for x in out],[1,1,1])
 def test_ce_requires_pairing(self):
  rows=[dict(cell_id='A',cycle_index=1,discharge_capacity_mAh=98,charge_capacity_mAh=100)]
  meta=dict(id='ce',kind='cycling_summary',capabilities=['cycling'])
  with self.assertRaises(p.ValidationError):self.points('coulombic_efficiency',rows,meta)
  meta['ce_pairing']='explicit verified pairing';out,*_=self.points('coulombic_efficiency',rows,meta);self.assertEqual(out[0]['y'],98)
 def test_energy_efficiency_known_ratio(self):
  rows=[dict(cell_id='A',cycle_index=1,discharge_capacity_mAh=98,discharge_energy_Wh=9,charge_energy_Wh=10)]
  meta=dict(id='energy',kind='cycling_summary',capabilities=['cycling'],ce_pairing='verified')
  out,*_=self.points('energy_efficiency',rows,meta);self.assertEqual(out[0]['y'],90)
 def test_eis_sign_and_bode(self):
  rows=[dict(cell_id='A',cycle_index=0,frequency_Hz=100,z_real_Ohm=3,z_imag_Ohm=-4)]
  meta=dict(id='eis',kind='eis',capabilities=['nyquist','bode_magnitude','bode_phase'],imaginary_convention='signed')
  out,*_=self.points('nyquist',rows,meta);self.assertEqual((out[0]['x'],out[0]['y']),(3,4))
  out,*_=self.points('bode_magnitude',rows,meta);self.assertEqual(out[0]['y'],5)
  out,*_=self.points('bode_phase',rows,meta);self.assertAlmostEqual(out[0]['y'],-53.13010235415598)
  meta.pop('imaginary_convention')
  with self.assertRaises(p.ValidationError):self.points('nyquist',rows,meta)
 def test_cv_preserves_acquisition_order(self):
  rows=[dict(cell_id='A',cycle_index=0,voltage_V=v,current_A=i) for v,i in [(0,0),(1,2),(.5,-1)]]
  out,*_=self.points('cv',rows,dict(kind='cv',capabilities=['cv']));self.assertEqual([r['x'] for r in out],[0,1,.5])
 def test_comprehensive_styles_do_not_change_values(self):
  with tempfile.TemporaryDirectory() as td:
   td=Path(td);file=td/'input.csv'
   with file.open('w',newline='') as f:w=csv.DictWriter(f,self.rows[0]);w.writeheader();w.writerows(self.rows)
   p.write_json(file.with_suffix('.metadata.json'),self.meta)
   c=copy.deepcopy(self.base);c['plot_type']='gcd';a=p.render(file,c,td/'a')
   c['style'].update(title='样品 ABC',xlabel='Capacity X',ylabel='Voltage Y',grid=True,marker='o',show_top=True,annotations=[dict(text='重点',x=.2,y=.7)],colors={'*':'#123456'},legend_labels={'*':'ABC'},xticks=[0,1,2],margins=[.2,.95,.28,.9])
   b=p.render(file,c,td/'b');self.assertEqual(a['plot_data_sha256'],b['plot_data_sha256']);text=(td/'b/figure.svg').read_text();self.assertIn('样品 ABC',text);self.assertIn('重点',text);self.assertIn('#123456',text)
 def test_xlsx_all_sheet_metadata(self):
  import openpyxl
  with tempfile.TemporaryDirectory() as td:
   file=Path(td)/'sample.xlsx';book=openpyxl.Workbook();book.active.title='first';book.active.append(['cycle','Q']);book.active.append([0,1]);s=book.create_sheet('second');s.append(['V','I']);s.append([1,2]);book.save(file)
   result=worker.run(dict(action='preview',path=str(file)));self.assertEqual(result['sheets'],['first','second']);result=worker.run(dict(action='preview',path=str(file),sheet='second'));self.assertEqual(result['fields'],['V','I'])
 def test_unknown_nested_style_blocked(self):
  for patch in [dict(style={'series_styles':{'*':{'code':'exec'}}}),dict(style={'annotations':[{'text':'x','x':0,'y':0,'command':'x'}]}),dict(style={'legend_bbox':[3,0]})]:
   with self.assertRaises(p.ValidationError):p.merge_patch(self.base,patch)
if __name__=='__main__':unittest.main(verbosity=2)
