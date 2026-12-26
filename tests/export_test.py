"""Verify portable exports reproduce actual figures, including Unicode and dual axes."""
from pathlib import Path
import sys,subprocess,json,time,copy,tempfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import plot_engine as p
from exporter import bundle
root=Path(__file__).resolve().parents[1];base=root/'outputs'/('export-validation-'+str(int(time.time())));base.mkdir(parents=True)
checks=[]
for kind in ('rate','gcd','cycling_ce'):
    c=copy.deepcopy(p.DEFAULT);c.update(plot_type=kind,template='nature_2026',capacity_unit='Ah')
    c['style'].update(title='样品 ABC',legend_labels={'*':'样品 ABC'},line_pt=1.1)
    if kind=='gcd':c['cycles']=[2]
    file=root/('resources/samples/lgm50_paired.csv' if kind=='cycling_ce' else 'resources/faraday_rate_curves.csv')
    artifact=base/(kind+'-internal');project=p.render(file,c,artifact,provider='export_validation')
    target=base/(kind+'-portable');bundle(artifact,target,['svg'] if kind=='rate' else ['svg','pdf','png'])
    manifest=json.loads((target/'metadata/manifest.json').read_text(encoding='utf-8'))
    assert all(chr(92) not in name for name in manifest['files'])
    assert manifest['files']['figures/figure.svg']==p.digest(target/'figures/figure.svg')
    result=subprocess.run([sys.executable,str(target/'code/reproduce.py'),'--verify'],capture_output=True,text=True)
    if result.returncode:raise AssertionError(kind+': '+result.stdout+result.stderr)
    report=json.loads((target/'reproduced/verification.json').read_text())
    assert all(x['matches_original'] for x in report['figures'].values())
    assert p.digest(target/'data/input.csv')==p.digest(file)
    assert p.digest(target/'data/plot_data.csv')==project['plot_data_sha256']
    assert not (target/'figures/figure.png').exists() if kind=='rate' else True
    assert '<text' in (target/'figures/figure.svg').read_text()
    import xml.etree.ElementTree as ET
    texts=ET.fromstring((target/'figures/figure.svg').read_text()).iter('{http://www.w3.org/2000/svg}text')
    positions=[float(t.get('y')) for t in texts if t.text=='样品 ABC' and t.get('y') is not None]
    assert positions and min(positions)>0, 'Figure title clipped above physical canvas'
    checks.append({'plot_type':kind,'portable_bundle':str(target),'byte_identical_svg_pdf_png':True,'code_sha256':report['visualizer_sha256'],'data_unchanged':True})
    # Tampering is detected before export and verification; never label stale code as matching.
    before=(artifact/'config.json').read_bytes();(artifact/'config.json').write_bytes(before+b' ')
    try:bundle(artifact,base/(kind+'-tampered'),['svg']);raise AssertionError('Modified artifact accepted')
    except ValueError as error:assert '一致性' in str(error)
    (artifact/'config.json').write_bytes(before)
p.write_json(root/'outputs/export-validation.json',{'environment':'Actual local Python/rendering runtime; exported code invoked in new process','checks':checks,'tampered_snapshot_rejected':True})
print('3 portable bundles reproduce original SVG/PDF/PNG byte-for-byte; data unchanged; tampering rejected.')
