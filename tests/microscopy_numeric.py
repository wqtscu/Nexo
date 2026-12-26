"""Independent synthetic known answers plus public STEM usability and native PPTX."""
import copy,json,os,sys,time,unittest,zipfile
from pathlib import Path
import numpy as np
from PIL import Image
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import microscopy_tools as mt
WORK=ROOT/('build/v'+json.loads((ROOT/'package.json').read_text())['version'])/'microscopy';WORK.mkdir(parents=True,exist_ok=True)
OUT=ROOT/('outputs/v'+json.loads((ROOT/'package.json').read_text())['version'])/'microscopy';OUT.mkdir(parents=True,exist_ok=True)
REPORT={'synthetic':{},'public':{},'exports':[]}
def params(**kw):return {**mt.IMAGE_DEFAULT,**kw}
class Microscopy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        yy,xx=np.mgrid[:128,:160];cls.truth=[(23.3,28.7),(57.6,33.2),(95.4,69.8),(125.2,96.3)]
        clean=np.full(xx.shape,.12)
        for i,(x,y) in enumerate(cls.truth):clean+=(.55+i*.04)*np.exp(-.5*((xx-x)**2/1.5**2+(yy-y)**2/1.8**2))
        noisy=clean+np.random.default_rng(7291).normal(0,.003,clean.shape);cls.atom_file=WORK/'synthetic_atoms.tif';Image.fromarray(noisy.astype(np.float32)).save(cls.atom_file)
        cls.ramp=WORK/'synthetic_ramp.tif';Image.fromarray((xx+2*yy).astype(np.float32)).save(cls.ramp)
        cls.sine=WORK/'synthetic_grating.tif';a=10+np.cos(2*np.pi*xx*16/160)+.2*np.cos(2*np.pi*yy*8/128);Image.fromarray(a.astype(np.float32)).save(cls.sine)
    def test_01_candidate_groundtruth(self):
        d,rows,w,_=mt.compute_image(self.atom_file,params(operation='atoms',atom_min_distance_px=10,atom_fit_radius_px=4,atom_threshold_rel=.2),{})
        self.assertEqual(len(rows),4);self.assertTrue(all(r['fit_ok'] for r in rows));errors=[np.hypot(r['centroid_x_px']-t[0],r['centroid_y_px']-t[1]) for r,t in zip(rows,self.truth)];self.assertLess(max(errors),.06);REPORT['synthetic']['localization_error_px']=errors;self.assertTrue(all(r['element']=='unassigned' for r in rows));self.assertTrue(any('元素' in x for x in w))
    def test_02_roi_global_coordinates(self):
        d,rows,_,_=mt.compute_image(self.atom_file,params(operation='atoms',roi=[40,20,110,90],atom_min_distance_px=10,atom_fit_radius_px=4,atom_threshold_rel=.2),{})
        self.assertEqual(len(rows),2);self.assertAlmostEqual(rows[0]['centroid_x_px'],57.6,delta=.06);self.assertEqual(d['stats']['roi'],[40,20,110,90]);self.assertEqual(d['raw'].shape,(70,70))
    def test_03_fft_frequency_axes(self):
        d,_,_,_=mt.compute_image(self.sine,params(operation='fft',fft_window='none'),{})
        fy,fx=np.unravel_index(d['fft'].argmax(),d['fft'].shape);extent=d['stats']['fft']['extent'];step=d['stats']['fft']['frequency_bin_x'];freq=extent[0]+step*(fx+.5);self.assertAlmostEqual(abs(freq),.1);self.assertAlmostEqual(d['stats']['fft']['frequency_bin_y'],1/128);REPORT['synthetic']['fft_dominant_cycles_per_px']=abs(freq)
    def test_04_fft_calibrated_and_odd_size(self):
        d,_,_,_=mt.compute_image(self.sine,params(operation='fft',roi=[3,5,144,104],pixel_size=.02,unit='nm',calibration_source='Synthetic test calibration'),{})
        fm=d['stats']['fft'];self.assertEqual(fm['frequency_unit'],'cycles/nm');self.assertAlmostEqual(fm['frequency_bin_x'],1/(141*.02));self.assertEqual(fm['shape_yx'],[99,141])
    def test_05_profile_known_answer(self):
        d,rows,_,_=mt.compute_image(self.ramp,params(operation='profile',profile_line=[10,20,30,20],profile_width_px=3),{})
        self.assertEqual(len(rows),21);self.assertAlmostEqual(rows[0]['raw_intensity'],50);self.assertAlmostEqual(rows[-1]['raw_intensity'],70);self.assertAlmostEqual(rows[-1]['distance'],20);self.assertEqual(d['plot_points'][0]['series'],'Raw intensity profile')
    def test_06_profile_boundary_refused(self):
        with self.assertRaisesRegex(ValueError,'完全位于'):mt.compute_image(self.ramp,params(operation='profile',profile_line=[10,0,30,0],profile_width_px=3),{})
    def test_07_crop_no_resampling(self):
        d,rows,_,_=mt.compute_image(self.ramp,params(operation='crop',roi=[20,30,60,80]),{});a=mt.read_gray(self.ramp)[30:80,20:60];self.assertTrue(np.allclose(d['raw'],(a-a.min())/np.ptp(a)));self.assertEqual(rows,[])
    def test_08_no_guessing(self):
        for patch in [dict(operation='zoom'),dict(operation='profile'),dict(operation='atoms',atom_color_by='element'),dict(pixel_size=.1)]:
            with self.assertRaises(ValueError):mt.validate_image(params(**patch))
        with self.assertRaisesRegex(ValueError,'上限'):mt.compute_image(self.atom_file,params(operation='atoms',atom_max_count=1),{})
    def test_09_large_overview_only_resampling(self):
        p=WORK/'synthetic_large.tif';a=np.broadcast_to(np.arange(2200,dtype=np.uint16),(2200,2200));Image.fromarray(a).save(p)
        with self.assertRaisesRegex(ValueError,'419'):mt.compute_image(p,params(),{})
        d,_,w,_=mt.compute_image(p,params(operation='zoom',roi=[100,100,400,500]),{});self.assertEqual(d['raw'].shape,(400,300));self.assertGreater(d['stats']['overview_stride'],1);self.assertEqual(d['stats']['overview_extent'][0]+d['stats']['overview_stride']/2,0);self.assertTrue(any('定量' in x for x in w));REPORT['synthetic']['large_source_pixels']=int(a.size)
    def test_10_public_stem(self):
        p=ROOT/'resources/materials15/microscopy/stem_zro2.tif';meta=json.loads(p.with_suffix('.metadata.json').read_text());start=time.monotonic();d,rows,w,_=mt.compute_image(p,params(operation='atoms',roi=[400,400,656,656],atom_min_distance_px=7,atom_threshold_rel=.22,atom_fit_radius_px=3),meta)
        self.assertGreater(len(rows),50);self.assertTrue(all(400<=r['centroid_x_px']<656 for r in rows));self.assertIsNone(d['stats']['pixel_size']);REPORT['public']={'source':meta['source_url'],'license':meta['license'],'sha256':meta['sha256'],'roi':[400,400,656,656],'candidate_count':len(rows),'fit_ok':sum(r['fit_ok'] for r in rows),'seconds':time.monotonic()-start,'accuracy':'No ground-truth coordinates; tested usability only','warnings':w}
    def test_11_render_native_exports(self):
        import materials_engine as me
        import matplotlib.pyplot as plt
        from unittest.mock import patch
        from plot_engine import DEFAULT
        from material_visualizer import draw_plot
        from exporter import prepare_fonts
        p=ROOT/'resources/materials15/microscopy/stem_zro2.tif';meta=json.loads(p.with_suffix('.metadata.json').read_text())
        variants={'zoom':dict(roi=[400,400,656,656]),'fft':dict(roi=[400,400,656,656]),'atoms':dict(roi=[400,400,656,656],atom_min_distance_px=7,atom_threshold_rel=.22,atom_color_by='intensity'),'pseudocolor':dict(roi=[400,400,656,656]),'profile':dict(roi=[400,400,656,656],profile_line=[420,500,620,500],profile_width_px=3)}
        for op,opts in variants.items():
            target=OUT/op;target.mkdir(exist_ok=True);m=params(operation=op,**opts);d,rows,w,_=mt.compute_image(p,m,meta);np.savez_compressed(target/'image_arrays.npz',**d['arrays']);info={k:d[k] for k in ('contours','stats','atoms','profile')};info['analysis_config']=m;(target/'material_display.json').write_text(json.dumps(info));c=me.merge(DEFAULT,{'plot_type':'micrograph','materials':{},'style':{'width_mm':180,'height_mm':95,'legend':'none','font_pt':9,'zero_y_min':False}});c['materials']=m;prepare_fonts(target,c,['x (px)','y (px)'])
            with patch.object(plt,'close'):
                tpl=draw_plot(d['plot_points'],'x','y',c,target,'Guo 2021; CC BY 4.0; https://zenodo.org/records/5520169')
                fig=plt.gcf();fig.canvas.draw();renderer=fig.canvas.get_renderer()
                for axis in fig.axes:
                    for artist in [axis.xaxis.label,axis.yaxis.label,axis.title]:
                        if artist.get_text():
                            bounds=artist.get_window_extent(renderer);self.assertGreaterEqual(bounds.x0,0);self.assertLessEqual(bounds.x1,fig.bbox.x1);self.assertGreaterEqual(bounds.y0,0);self.assertLessEqual(bounds.y1,fig.bbox.y1)
            plt.close(fig)
            slide=zipfile.ZipFile(target/'figure.pptx').read('ppt/slides/slide1.xml').decode();self.assertGreater(slide.count('<p:sp>'),20);self.assertGreater(slide.count('<p:pic>'),0)
            if op in ('zoom','fft','profile'):self.assertIn('source_roi_selection',slide)
            if op=='atoms':self.assertIn('atom_candidate_',slide)
            if op=='zoom':self.assertIn('roi_zoom_connector',slide)
            self.assertTrue((target/'figure.png').is_file());REPORT['exports'].append({'operation':op,'native_shapes':slide.count('<p:sp>'),'bitmaps':slide.count('<p:pic>'),'path':str(target)})
    def test_12_legacy_archive_schema(self):
        import materials_engine as me
        from plot_engine import DEFAULT
        from material_visualizer import draw_plot
        from exporter import prepare_fonts
        legacy_keys={'operation','denoise','strength','threshold','polarity','min_area_px','exclude_border','roi','pixel_size','unit','calibration_source','view','overlay_color','contour_width','scale_bar','bins'}
        m=params(operation='segment',min_area_px=10,threshold=.5);d,rows,_,_=mt.compute_image(self.atom_file,m,{})
        old={k:v for k,v in m.items() if k in legacy_keys};stats=dict(d['stats']);stats.pop('renderer_version')
        target=OUT/'legacy-schema';target.mkdir(exist_ok=True);np.savez_compressed(target/'image_arrays.npz',raw=d['raw'],processed=d['processed'],fft=np.zeros((0,0)))
        (target/'material_display.json').write_text(json.dumps({'stats':stats,'contours':d['contours'],'analysis_config':old}))
        c=me.merge(DEFAULT,{'plot_type':'micrograph','style':{'width_mm':180,'height_mm':95,'legend':'none','font_pt':9,'zero_y_min':False}});c['materials']=old;prepare_fonts(target,c,['x','y']);draw_plot(d['plot_points'],'x','y',c,target,'Synthetic compatibility fixture')
        self.assertTrue((target/'figure.pptx').is_file());self.assertIn('region_', (target/'figure.svg').read_text());REPORT['legacy_schema']={'old_material_keys_only':True,'no_full_array':True,'no_renderer_version':True,'rendered':True}
if __name__=='__main__':
    start=time.monotonic();result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Microscopy));REPORT['tests']={'run':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'seconds':time.monotonic()-start};(OUT/'benchmark.json').write_text(json.dumps(REPORT,ensure_ascii=False,indent=2)+'\n');sys.exit(not result.wasSuccessful())
