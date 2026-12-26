"""Integration checks against the actual materials engine and portable export code."""
import json,shutil,subprocess,sys,time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import materials_engine as me,exporter
from plot_engine import DEFAULT
BASE=ROOT/('outputs/v'+json.loads((ROOT/'package.json').read_text())['version'])/'microscopy';WORK=ROOT/('build/v'+json.loads((ROOT/'package.json').read_text())['version'])/'microscopy/roundtrip';WORK.mkdir(parents=True,exist_ok=True)
p=ROOT/'resources/materials15/microscopy/stem_zro2.tif';items=json.loads((ROOT/'resources/materials15/microscopy/presets.json').read_text());report=[]
for item in items:
    op=item['patch']['materials']['operation'];target=WORK/op;bundle=BASE/(op+'-export')
    for path in (target,bundle):
        if path.exists():shutil.rmtree(path)
    start=time.monotonic();cfg=me.merge(DEFAULT,item['patch']);r=me.render({'path':str(p),'out':str(target),'instruction':'Public STEM fixture integration round trip'},cfg);exporter.bundle(target,bundle,['png','pptx','svg'])
    run=subprocess.run([sys.executable,str(bundle/'code/reproduce.py'),'--verify'],text=True,capture_output=True,timeout=90)
    if run.returncode:raise RuntimeError(op+': '+run.stdout+run.stderr)
    evidence=me.interpret({'artifact':str(target)});assert evidence['available']==bool(r['measurement_count'])
    report.append({'operation':op,'measurement_count':r['measurement_count'],'render_seconds_including_replay':time.monotonic()-start,'verification':json.loads(run.stdout),'bundle':str(bundle)})
    print(op,'OK',flush=True)
(BASE/'roundtrip.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
