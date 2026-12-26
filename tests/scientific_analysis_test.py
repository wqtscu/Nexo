import unittest,sys,copy,json
from pathlib import Path
import numpy as np
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import scientific_analysis as a,research_engine as r,table_io
from plot_engine import DEFAULT

def config(op,x,ys,**options):
    return r.merge(DEFAULT,{'plot_type':'line','mapping':{'x':x,'y':ys},'analysis':{'scientific':{'operation':op,**options}},'style':{'font_family':'Arial','width_mm':130,'height_mm':90}})

class Scientific(unittest.TestCase):
    def test_01_eis_known_parameters(self):
        f=np.geomspace(1e5,.001,100);truth=[4.,100.,.0002];z=a.circuit_z(f,truth,'R0-p(R1,C1)')
        rows=[dict(frequency_Hz=ff,z_real_Ohm=zz.real,z_imag_Ohm=zz.imag) for ff,zz in zip(f,z)]
        self.eis_rows=rows
        c=config('eis_fit','frequency_Hz',['z_real_Ohm','z_imag_Ohm']);out=a.compute(rows,list(rows[0]),c)
        np.testing.assert_allclose([x['value'] for x in out[5]],truth,rtol=1e-5)
        self.assertEqual(len(out[6]),100);self.assertFalse(out[4][1]['kk_validation_performed'])
    def test_02_eis_negative_imaginary(self):
        f=np.geomspace(1e4,.01,50);z=a.circuit_z(f,[2,60,.002,.8],'R0-p(R1,CPE1)');rows=[dict(frequency_Hz=ff,z_real_Ohm=zz.real,negative_imag_Ohm=-zz.imag) for ff,zz in zip(f,z)]
        c=config('eis_fit','frequency_Hz',['z_real_Ohm','negative_imag_Ohm'],circuit='R0-p(R1,CPE1)',imaginary='negative');result=a.compute(rows,list(rows[0]),c)
        np.testing.assert_allclose([x['value'] for x in result[5]],[2,60,.002,.8],rtol=1e-4)
        c['analysis']['scientific']['imaginary']='signed'
        with self.assertRaisesRegex(ValueError,'−Z'):a.compute(rows,list(rows[0]),c)
    def test_03_eis_unknown_units_refused(self):
        for name in ('Frequency','f','scan_rate'):
            with self.assertRaises(ValueError):a.unit(name,'frequency')
    def test_04_b_value(self):
        rows=[{'scan_rate_mV_s':x,'peak_current_A':.01*(x*.001)**.73} for x in (.1,.2,.5,1,2)]
        out=a.compute(rows,list(rows[0]),config('cv_bvalue','scan_rate_mV_s',['peak_current_A']))
        self.assertAlmostEqual(out[5][0]['b'],.73,places=10);self.assertAlmostEqual(out[5][0]['r_squared'],1,places=10)
        with self.assertRaises(ValueError):a.compute(rows[:2],list(rows[0]),config('cv_bvalue','scan_rate_mV_s',['peak_current_A']))
    def test_05_dunn_shared_grid(self):
        rows=[{'potential_V':x,'scan_rate_mV_s':v,'current_A':(.2+x)*v*.001+.01*np.sqrt(v*.001)} for x in (1.,1.1,1.2) for v in (.1,.2,.5,1.)]
        c=config('cv_dunn','potential_V',['current_A'],rate_column='scan_rate_mV_s',scan_rate_mV_s=.5);out=a.compute(rows,list(rows[0]),c)
        np.testing.assert_allclose([z['k2_A_per_sqrt_V_s'] for z in out[5]],[.01]*3,rtol=1e-10)
        self.assertEqual(len(out[6]),len(rows))
        self.assertTrue(all(z['n_scan_rates']==4 for z in out[5]))
        np.testing.assert_allclose([z['r_squared'] for z in out[5]],1.,atol=1e-12)
        np.testing.assert_allclose([z['residual_A'] for z in out[6]],0.,atol=1e-12)
        # A measured-rate perturbation must remain visible in the residual table;
        # it cannot disappear just because another rate is selected for plotting.
        noisy=copy.deepcopy(rows);noisy[0]['current_A']+=.0001
        perturbed=a.compute(noisy,list(rows[0]),c)
        self.assertGreater(perturbed[5][0]['rmse_A'],0)
        self.assertLess(perturbed[5][0]['r_squared'],1)
        current_residuals=[r for r in perturbed[6] if r['potential_V']==1.]
        self.assertEqual(len(current_residuals),4)
        self.assertAlmostEqual(perturbed[5][0]['rmse_A'],np.sqrt(np.mean([r['residual_A']**2 for r in current_residuals])),places=15)
        for result in current_residuals:self.assertAlmostEqual(result['observed_A']-result['predicted_A'],result['residual_A'],places=15)
        with self.assertRaisesRegex(ValueError,'同一电位'):a.compute(rows[:-1],list(rows[0]),c)
        with self.assertRaisesRegex(ValueError,'同一电位'):a.compute(rows+[rows[0]],list(rows[0]),c)
    def test_06_gitt_formula_and_guards(self):
        rows=[{'potential_V':3.,'delta_Es_V':.001,'delta_Et_IR_corrected_V':.05,'pulse_s':600}]
        c=config('gitt','potential_V',['delta_Es_V','delta_Et_IR_corrected_V','pulse_s'],length_cm=.001,length_source='synthetic planar nVm/S',gitt_assumptions_confirmed=True)
        out=a.compute(rows,list(rows[0]),c);self.assertAlmostEqual(out[5][0]['D_cm2_s'],4e-6/(np.pi*600)*(.001/.05)**2,places=18)
        c['analysis']['scientific']['gitt_assumptions_confirmed']=False
        with self.assertRaisesRegex(ValueError,'确认'):a.compute(rows,list(rows[0]),c)
    def test_07_spectrum_integral_and_descending(self):
        x=np.linspace(100,200,101);y=2*x+3;rows=[{'Raman_shift_cm-1':xx,'Intensity_au':yy} for xx,yy in zip(x,y)]
        c=config('spectrum','Raman_shift_cm-1',['Intensity_au'],integration_range=[110.3,180.8])
        out=a.compute(rows,list(rows[0]),c);integral=out[5][-1]['integral'];self.assertAlmostEqual(integral,180.8**2+3*180.8-110.3**2-3*110.3,places=7)
        reverse=a.compute(rows[::-1],list(rows[0]),c);self.assertEqual(reverse[5],out[5])
    def test_08_spectrum_smoothing_validation(self):
        with self.assertRaises(ValueError):config('spectrum','x',['y'],smoothing_window=4)
        with self.assertRaises(ValueError):config('spectrum','x',['y'],smoothing_window=3,polynomial=3)
    def test_09_no_density_or_missing(self):
        with self.assertRaises(ValueError):a.unit('Current_mA/g','current')
        rows=[{'scan_rate_mV_s':.1,'peak_current_A':None}]
        with self.assertRaisesRegex(ValueError,'缺失'):a.compute(rows,list(rows[0]),config('cv_bvalue','scan_rate_mV_s',['peak_current_A']))
    def test_10_public_eis_and_exports(self):
        from exporter import bundle
        path=ROOT/'resources/samples/keysight_eis.csv';rows,fields,_=table_io.read(path)
        c=config('eis_fit','frequency_Hz',['z_real_Ohm','z_imag_Ohm'],circuit='R0-p(R1,CPE1)-W1')
        c['mapping']['group']='cell_id';out=ROOT/('build/v'+json.loads((ROOT/'package.json').read_text())['version'])/'scientific-public';out.parent.mkdir(parents=True,exist_ok=True)
        import shutil
        if out.exists():shutil.rmtree(out)
        result=r.render({'path':str(path),'out':str(out),'inputs':[{'path':str(path),'metadata':str(path.with_suffix('.metadata.json')),'dataset_id':'keysight_eis'}]},c)
        self.assertTrue(result['project']['scientific_analysis']);self.assertEqual(result['measurement_count'],15)
        self.assertTrue((out/'figure.pptx').is_file())
        target=ROOT/('outputs/v'+json.loads((ROOT/'package.json').read_text())['version'])/'eis-public-export'
        if target.exists():shutil.rmtree(target)
        bundle(out,target,['png','pptx'])
        self.assertTrue((target/'data/residuals.csv').is_file());self.assertTrue((target/'code/scientific_analysis.py').is_file())
        evidence={'public_data':'https://zenodo.org/records/15422339','license':'CC BY 4.0','computed_methods':result['project']['calculations'],'warnings':result['warnings']}
        (ROOT/('outputs/v'+json.loads((ROOT/'package.json').read_text())['version'])/'eis-public-validation.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2))
        report=a.interpret({'artifact':str(out)});self.assertTrue(report['available'])


    def test_12_disabling_scientific_analysis_redraws_normally(self):
        import tempfile
        from visualizer import draw_plot
        c=config('none','x',['y'])
        with tempfile.TemporaryDirectory() as td:
            draw_plot([{'x':1.,'y':2.,'series':'A','phase':'data','cell_id':'A'},{'x':2.,'y':3.,'series':'A','phase':'data','cell_id':'A'}],'x','y',c,td)
            self.assertTrue((Path(td)/'figure.pptx').is_file())

    def test_11_units_preserve_si_prefix_and_reject_normalized_values(self):
        for unit_name,factor in [('MOhm',1e6),('mOhm',.001),('MΩ',1e6),('mΩ',.001),('kΩ',1000.)]:
            self.assertEqual(a.unit('Zreal ('+unit_name+')','impedance'),factor)
        for unit_name in ['mA/g','mA g^-1','mA g⁻¹','mA cm^-2','mA cm⁻²','mA/cm2','mA/cm²','mA/(cm^2)','mA mm−2','A kg^-1']:
            with self.subTest(unit=unit_name):
                with self.assertRaisesRegex(ValueError,'归一化'):a.unit('Current ('+unit_name+')','current')
        for unit_name in ['Ohm cm^2','Ω cm²','Ω·cm²','Ohm*cm2','kΩ×mm²','Ohm cm-2','Ohm/cm²','Ohm g']:
            with self.subTest(unit=unit_name):
                with self.assertRaisesRegex(ValueError,'归一化'):a.unit('Zreal ('+unit_name+')','impedance')
        self.assertEqual(a.unit('peak_current_mA','current'),.001)
        self.assertEqual(a.unit('frequency_Hz','frequency'),1.)

if __name__=='__main__':unittest.main(verbosity=2)
