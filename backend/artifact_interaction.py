"""Recover object geometry from an immutable saved plot."""
import csv
import json
import os
import shutil
import tempfile
from pathlib import Path


def recover(artifact_path):
    # Upgrade only geometry for a saved plot: no API, source-data analysis,
    # new figure version, or writes to the immutable plot/export files.
    import visualizer as visual
    artifact=Path(artifact_path);config=json.loads((artifact/'config.json').read_text());spec=json.loads((artifact/'plot_spec.json').read_text())
    from plot_engine import DEFAULT
    config['style']={**DEFAULT['style'],**config['style']};points=[]
    with (artifact/'plot_data.csv').open(newline='',encoding='utf-8') as source:
        for row in csv.DictReader(source):
            points.append({k:int(v) if spec['point_field_types'][k]=='integer' else float(v) if spec['point_field_types'][k]=='number' else v for k,v in row.items() if v!=''})
    with tempfile.TemporaryDirectory(prefix='.interaction-',dir=artifact.parent) as directory:
        target=Path(directory)
        for name in ('material_display.json','image_arrays.npz'):
            if (artifact/name).is_file():shutil.copy2(artifact/name,target/name)
        os.environ['VOLTF_INTERACTION_ONLY']='1'
        try:visual.draw_plot(points,spec['xlabel'],spec['ylabel'],config,target,spec.get('attribution'))
        except visual.InteractionReady:pass
        finally:
            os.environ.pop('VOLTF_INTERACTION_ONLY',None)
            from matplotlib import pyplot as plt
            plt.close('all')
        return json.loads((target/'interaction.json').read_text())
