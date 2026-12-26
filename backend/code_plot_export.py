"""Verify and export code figures without executing their scripts in the host."""
import json, hashlib, shutil
from pathlib import Path

def verified(artifact):
    src=Path(artifact).resolve();project=json.loads((src/'project.json').read_text());proof=project['reproducibility']
    for name,expected in proof['files'].items():
        target=(src/name).resolve()
        if not target.is_relative_to(src) or hashlib.sha256(target.read_bytes()).hexdigest()!=expected:
            raise ValueError('Code figure snapshot modified: '+name)
    return src,project,proof

def export(artifact,target,formats,include_project=False):
    from exporter import validate_target
    dst=validate_target(artifact,target,formats);src,project,proof=verified(artifact)
    if any(ext not in proof['expected_figures'] for ext in formats):raise ValueError('Requested format was not generated for this figure.')
    dst.mkdir(parents=True,exist_ok=False)
    try:
        if include_project:
            # Retain identical relative paths; inputs and scripts are portable and hash-verifiable.
            for name in proof['files']:
                p=dst/name;p.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src/name,p)
            shutil.copy2(src/'project.json',dst/'project.json')
            (dst/'README.txt').write_text('Nexo Python figure\nplot.py contains the complete drawing code; request.json maps immutable source IDs to inputs. code/code_plot_runner.py runs the script with NumPy, pandas, Matplotlib and optional SciPy. Re-run inside Nexo for OS isolation; do not execute unreviewed code without isolation. Original figures remain unchanged when making a new version. See project.json for exact SHA256 values.\n',encoding='utf-8')
            (dst/'metadata').mkdir(exist_ok=True)
            (dst/'metadata/manifest.json').write_text(json.dumps(proof))
        else:
            for ext in formats:shutil.copy2(src/('figure.'+ext),dst/('figure.'+ext))
            shutil.copy2(src/'caption.txt',dst/'attribution.txt')
        return {'path':str(dst),'formats':formats,'files':len(list(dst.rglob('*')))}
    except Exception:
        shutil.rmtree(dst);raise
