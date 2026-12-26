"""Reproduce a corresponding VoltFigure export; no cloud API or app needed."""
import argparse,csv,hashlib,json,os,sys
from pathlib import Path

def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify',action='store_true',help='Verify original file hashes and regenerated SVG/PDF/PNG/PPTX hashes')
    parser.add_argument('--output',type=Path,help='Output directory (default: reproduced/)')
    args=parser.parse_args();root=Path(__file__).resolve().parent.parent
    manifest=json.loads((root/'metadata/manifest.json').read_text(encoding='utf-8'))
    if args.verify:
        for file,digest in manifest['files'].items():
            path=(root/file).resolve()
            if root not in path.parents or sha(path)!=digest:raise ValueError('Original export integrity failed: '+file)
    # Reuse the caller's or Matplotlib's normal per-user cache. Creating a fresh
    # cache for every export needlessly rescans all macOS fonts via system_profiler.
    os.environ['VOLTF_FONT_DIR']=str(root/'code/fonts')
    os.environ['VOLTF_FONT_PATH']=str(root/'code/fonts/NotoSansSC-Regular.ttf')
    os.environ['MPL_IGNORE_SYSTEM_FONTS']='1'
    from visualizer import register_system_arial
    register_system_arial()
    font_requirements=root/'code/fonts/system-fonts.json'
    if font_requirements.exists():
        from matplotlib import font_manager
        for font in json.loads(font_requirements.read_text()).get('fonts',[]):
            actual=font_manager.findfont(font_manager.FontProperties(family=font['family'],weight=font['weight'],style=font['style']),fallback_to_default=False)
            if args.verify and sha(actual)!=font['sha256']:raise ValueError('Font version differs from the original: '+font['family']+'. Matching fonts are required for byte-identical output.')
    from visualizer import draw_plot
    config=json.loads((root/'metadata/config.json').read_text(encoding='utf-8'))
    spec=json.loads((root/'metadata/plot_spec.json').read_text(encoding='utf-8'))
    points=[]
    with (root/'data/plot_data.csv').open(newline='',encoding='utf-8') as file:
        for row in csv.DictReader(file):
            parsed={}
            for key,val in row.items():
                if val=='':continue
                kind=spec['point_field_types'][key]
                parsed[key]=int(val) if kind=='integer' else (float(val) if kind=='number' else val)
            points.append(parsed)
    out=(args.output or root/'reproduced').resolve()
    if 'pptx' in manifest['expected_figures']:
        from native_pptx import capture_native
        with capture_native(out,spec.get('attribution') or (root/'metadata/attribution.txt').read_text()):draw_plot(points,spec['xlabel'],spec['ylabel'],config,out,spec.get('attribution'))
    else:draw_plot(points,spec['xlabel'],spec['ylabel'],config,out,spec.get('attribution'))
    report={'points':len(points),'visualizer_sha256':sha(root/'code/visualizer.py'),'figures':{}}
    for ext,digest in manifest['expected_figures'].items():
        actual=sha(out/('figure.'+ext));report['figures'][ext]={'sha256':actual,'matches_original':actual==digest}
    (out/'verification.json').write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report,indent=2))
    if args.verify and not all(v['matches_original'] for v in report['figures'].values()):return 2
    return 0
if __name__=='__main__':sys.exit(main())
