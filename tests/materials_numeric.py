"""Known-answer checks, licensed public-data benchmarks, and export round trips.
Run: work/.venv/bin/python tests/materials_numeric.py
Synthetic fixtures are generated under work/, never presented as public data.
"""
import copy,csv,json,os,shutil,subprocess,sys,time,unittest,zipfile
from pathlib import Path
import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
import materials_engine as m
from plot_engine import DEFAULT
import exporter
OUT=Path(os.environ.get('VOLTF_TEST_OUTPUT',str(ROOT/'outputs/materials14')));OUT.mkdir(parents=True,exist_ok=True)
WORK=ROOT/'build/materials-validation';WORK.mkdir(parents=True,exist_ok=True)
REPORT={'synthetic':{},'public_xrd':[],'exports':[],'presets':[],
        'limits':['Public XRD has no phase or fitted-peak ground truth.',
                  'Threshold polarity and all settings are reported; no trained segmentation model.',
                  'No atom localization, strain or Rietveld refinement was tested.']}

def config(kind,materials=None,style=None):
    return m.merge(DEFAULT,{'plot_type':kind,'materials':materials or {},'style':{'width_mm':180,'height_mm':95,'marker':'none',**(style or {})}})

class Materials(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.x=np.arange(15,65,.02);cls.truth=[(23.4,.30,90),(38.1,.42,120),(54.5,.36,75)]
        rng=np.random.default_rng(7291);cls.y=8+.045*(cls.x-15)
        for center,width,amp in cls.truth:cls.y+=m.pseudo_voigt(cls.x,amp,center,width,.4,0,0)
        cls.y+=rng.normal(0,.15,len(cls.x));cls.xrd=WORK/'synthetic_known_peaks.csv'
        np.savetxt(cls.xrd,np.column_stack([cls.x,cls.y]),delimiter=',',header='two_theta_deg,intensity',comments='')
        yy,xx=np.mgrid[:192,:192];cls.clean=np.zeros((192,192),dtype=np.uint8)+30
        cls.mask=((xx-55)**2+(yy-62)**2<=20**2)|((xx-133)**2+(yy-125)**2<=15**2)
        cls.clean[cls.mask]=210;cls.image=WORK/'synthetic_discs.png';Image.fromarray(cls.clean).save(cls.image)
        cls.noisy=np.clip(cls.clean.astype(float)+rng.normal(0,10,cls.clean.shape),0,255).astype(np.uint8)
        cls.noise=WORK/'synthetic_noise.png';Image.fromarray(cls.noisy).save(cls.noise)

    def test_01_known_peak_positions_widths(self):
        p,rows,w,s=m.compute_xrd(self.xrd,config('xrd',{'fit':'pseudo_voigt','detect_peaks':True})['materials'],{})
        self.assertEqual(len(rows),3);self.assertTrue(all(r['fit_ok'] for r in rows))
        errors=[{'center_error_deg':abs(r['two_theta_deg']-t[0]),'fwhm_relative_error':abs(r['fwhm_deg']/t[1]-1)} for r,t in zip(rows,self.truth)]
        for e in errors:self.assertLess(e['center_error_deg'],.01);self.assertLess(e['fwhm_relative_error'],.03)
        REPORT['synthetic']['pseudo_voigt']=errors

    def test_02_baseline_accuracy(self):
        bg=m.asls(self.y,1e6,.01);truth=8+.045*(self.x-15)
        rmse=float(np.sqrt(np.mean((bg-truth)**2)));self.assertLess(rmse,.8)
        REPORT['synthetic']['baseline_rmse']=rmse

    def test_03_discs_area_and_no_calibration(self):
        display,rows,w,s=m.compute_image(self.image,config('micrograph',{'operation':'segment'})['materials'],{})
        self.assertEqual(len(rows),2);self.assertTrue(np.array_equal(display['mask'],self.mask));self.assertEqual(sum(r['area_px'] for r in rows),int(self.mask.sum()))
        self.assertTrue(all(r['unit']=='px' for r in rows));self.assertIsNone(s[0]['pixel_size'])
        REPORT['synthetic']['discs']={'regions':len(rows),'mask_iou':1.0,'area_px':sum(r['area_px'] for r in rows)}

    def test_04_calibration_and_roi(self):
        cfg=config('micrograph',{'operation':'segment','roi':[20,20,90,95],'pixel_size':2,'unit':'nm','calibration_source':'Synthetic fixture: explicit 2 nm/px'})
        d,rows,_,_=m.compute_image(self.image,cfg['materials'],{})
        self.assertEqual(len(rows),1);self.assertEqual(rows[0]['area'],rows[0]['area_px']*4);self.assertAlmostEqual(rows[0]['centroid_x_px'],55)
        self.assertGreater(min(x for c in d['contours'] for x,y in c['xy']),0)

    def test_05_denoise_known_ground_truth(self):
        results={}
        for mode in ('median','nl_means'):
            d,_,_,_=m.compute_image(self.noise,config('micrograph',{'operation':'denoise','denoise':mode})['materials'],{})
            # Use the exact input normalization for the untouched synthetic truth.
            truth=(self.clean-self.noisy.min()).astype(float)/(float(self.noisy.max())-float(self.noisy.min()))
            before=float(np.mean((d['raw']-truth)**2));after=float(np.mean((d['processed']-truth)**2))
            self.assertLess(after,before);results[mode]={'mse_before':before,'mse_after':after,'ratio':after/before}
        REPORT['synthetic']['denoise']=results

    def test_06_no_guessed_units(self):
        with self.assertRaisesRegex(ValueError,'标定'):config('micrograph',{'pixel_size':2})
        with self.assertRaisesRegex(ValueError,'波长'):config('xrd',{'wavelength_angstrom':1.54})
        with self.assertRaisesRegex(ValueError,'标定'):m.compute_image(self.image,config('micrograph',{'scale_bar':100})['materials'],{})

    def test_07_no_fake_advanced_algorithms(self):
        for op in ('atomap','strain','gpa'):
            with self.assertRaises(ValueError):config('micrograph',{'operation':op})
        # Structural refinement is now supported, but missing structure/instrument data must fail.
        cfg=config('xrd',{'fit':'rietveld'});target=WORK/'missing-refinement-inputs'
        if target.exists():shutil.rmtree(target)
        with self.assertRaisesRegex(ValueError,'CIF|仪器'):
            m.render({'path':str(self.xrd),'out':str(target)},cfg)

    def test_08_unknown_axis_rejected(self):
        p=WORK/'unknown.xy';np.savetxt(p,np.column_stack([self.x,self.y]))
        with self.assertRaisesRegex(ValueError,'横轴'):m.read_xrd(p)
        self.assertEqual(len(m.read_xrd(p,{'axis':'two_theta_deg'})[0]),len(self.x))

    def test_09_colored_and_multiframe_rejected(self):
        rgb=np.zeros((32,32,3),dtype=np.uint8);rgb[:,:,0]=128;p=WORK/'color.png';Image.fromarray(rgb).save(p)
        with self.assertRaisesRegex(ValueError,'灰度'):m.read_image(p)
        p=WORK/'stack.tif';a=Image.fromarray(self.clean);a.save(p,save_all=True,append_images=[a])
        with self.assertRaisesRegex(ValueError,'多帧'):m.read_image(p)

    def test_10_overlaps_rejected(self):
        x=np.arange(20,25,.01);y=m.pseudo_voigt(x,100,22,.12,.5,5,0)+m.pseudo_voigt(x,80,22.4,.12,.5,0,0)
        p=WORK/'overlap.csv';np.savetxt(p,np.column_stack([x,y]),delimiter=',',header='two_theta_deg,intensity',comments='')
        _,rows,_,_=m.compute_xrd(p,config('xrd',{'fit':'pseudo_voigt'})['materials'],{})
        self.assertEqual(len(rows),2);self.assertTrue(all(not r['fit_ok'] and 'overlapping' in r['failure'] for r in rows))

    def test_11_preview_pagination(self):
        p=m.preview(self.xrd,offset=51,limit=10);self.assertEqual(len(p['preview']),10);self.assertEqual(p['preview'][0]['two_theta_deg'],self.x[51])

    def test_12_fft_shape(self):
        d,_,_,_=m.compute_image(self.image,config('micrograph',{'operation':'fft'})['materials'],{})
        self.assertEqual(d['fft'].shape,self.clean.shape);self.assertTrue(np.isfinite(d['fft']).all())

    def test_20_public_xrd(self):
        for file in sorted((ROOT/'resources/materials').glob('opxrd*.csv')):
            start=time.monotonic();cfg=config('xrd',{'baseline':'asls','detect_peaks':True,'fit':'pseudo_voigt'})
            points,rows,w,s=m.compute_xrd(file,cfg['materials'],m.metadata(file))
            self.assertTrue(all(np.isfinite(p['y']) for p in points));self.assertGreater(len(points),20)
            REPORT['public_xrd'].append({'file':file.name,'sha256':m.sha(file),'seconds':round(time.monotonic()-start,3),'steps':s,'peaks':rows,'warnings':w,'accuracy_against_ground_truth':'not available'})

    def test_30_preset_render_and_export(self):
        import matplotlib.pyplot as plt
        from unittest.mock import patch
        for item in json.loads((ROOT/'resources/materials/presets.json').read_text()):
            folder=WORK/item['id']
            if folder.exists():shutil.rmtree(folder)
            src=(ROOT/'resources/research'/item['file']).resolve();cfg=m.merge(DEFAULT,item['patch']);start=time.monotonic()
            with patch.object(plt,'close'):
                r=m.render({'path':str(src),'out':str(folder),'instruction':'Verified public material preset'},cfg)
                fig=plt.gcf();fig.canvas.draw();renderer=fig.canvas.get_renderer()
                if cfg['plot_type']=='xrd':
                    for artist in [fig.axes[0].yaxis.get_offset_text(),*fig.axes[0].texts]:
                        if artist.get_text():
                            self.assertLessEqual(artist.get_window_extent(renderer).y1,fig.bbox.y1,
                                                 'XRD label must fit inside the fixed-size export')
            plt.close(fig)
            self.assertTrue((folder/'figure.svg').is_file());self.assertEqual(m.sha(src),r['project']['input_sha256'])
            preview=ROOT/'resources/research/previews'/f"{item['id']}.png";preview.parent.mkdir(exist_ok=True);shutil.copy2(folder/'preview.png',preview)
            REPORT['presets'].append({'id':item['id'],'seconds':round(time.monotonic()-start,2),'measurements':r['measurement_count'],'artifact':str(folder)})
            if item['id'] in ('xrd_fit','sem_regions','sem_denoise'):
                target=OUT/f"{item['id']}-export"
                if target.exists():shutil.rmtree(target)
                result=exporter.bundle(folder,target,['png','svg','pptx'])
                reproduce=target/'code/reproduce.py'
                run=subprocess.run([sys.executable,str(reproduce),'--verify'],capture_output=True,text=True,timeout=90)
                self.assertEqual(run.returncode,0,run.stdout+run.stderr)
                svg=(folder/'figure.svg').read_text();pptx=zipfile.ZipFile(folder/'figure.pptx');slide=pptx.read('ppt/slides/slide1.xml').decode()
                images=slide.count('<p:pic>');shapes=slide.count('<p:sp>');self.assertGreater(shapes,10)
                if cfg['plot_type']=='micrograph':self.assertIn('<image',svg);self.assertGreater(images,0)
                else:self.assertNotIn('<image',svg);self.assertEqual(images,0)
                REPORT['exports'].append({'id':item['id'],'folder':str(target),'native_shapes':shapes,'embedded_bitmaps':images,'roundtrip':json.loads(run.stdout)})
                evidence=m.interpret({'artifact':str(folder)});self.assertEqual(evidence['available'],bool(r['measurement_count']))
                if cfg['plot_type']=='micrograph':
                    import io,base64,xml.etree.ElementTree as ET
                    svg_root=ET.fromstring(svg);svg_images=list(svg_root.iter('{http://www.w3.org/2000/svg}image'))
                    for i,node in enumerate(svg_images,1):
                        svg_image=np.array(Image.open(io.BytesIO(base64.b64decode(node.get('{http://www.w3.org/1999/xlink}href').split(',')[1]))))
                        native_image=np.array(Image.open(io.BytesIO(pptx.read(f'ppt/media/image{i}.png'))))
                        self.assertEqual(svg_image.shape,native_image.shape)
                        # SVG uses a vertical transform; native image pixels are already top-down.
                        self.assertTrue(np.array_equal(np.flipud(svg_image),native_image))
                    wrong=copy.deepcopy(cfg);wrong['materials']['strength']=2.5
                    from material_visualizer import draw_plot
                    with self.assertRaisesRegex(ValueError,'分析参数已修改'):
                        draw_plot([], 'x','y',wrong,folder)

if __name__=='__main__':
    started=time.monotonic();suite=unittest.defaultTestLoader.loadTestsFromTestCase(Materials)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    REPORT['tests']={'run':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'seconds':round(time.monotonic()-started,2)}
    (OUT/'benchmark.json').write_text(json.dumps(REPORT,ensure_ascii=False,indent=2,allow_nan=False)+'\n')
    sys.exit(not result.wasSuccessful())
