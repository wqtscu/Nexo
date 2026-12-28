"""Passed as a step to the sealed Windows executor. No workspace paths cross the pipe."""
import base64
import os
from pathlib import Path
import runpy
import tempfile


def run(inputs):
    # The AppContainer launcher supplies an empty, per-job private temp folder.
    # Keep the inherited AppContainer ACL. On Windows mkdtemp's 0700
    # user-only ACL can exclude the container SID from its own new directory.
    job = Path(tempfile.gettempdir()).resolve() / 'plot'
    job.mkdir()
    frozen = []
    for name, data in inputs['files'].items():
        target = (job / name).resolve()
        if not target.is_relative_to(job) or ':' in name or '\\' in name:
            raise ValueError('Invalid snapshot entry')
        target.parent.mkdir(exist_ok=True, parents=True)
        with target.open('xb') as stream:
            stream.write(base64.b64decode(data, validate=True))
        if name.startswith('inputs/'):
            frozen.append(target)
    output = job / 'output'
    output.mkdir()
    (job / 'cache').mkdir()
    if (job / 'base').exists():
        # Use the same bundled font instead of transferring it twice.
        import shutil
        shutil.copytree(job / 'code/fonts', job / 'base/code/fonts', dirs_exist_ok=True)
    os.environ['MPLCONFIGDIR'] = str(job / 'cache')
    renderer = runpy.run_path(str(job / 'code/code_plot_runner.py'))['render']
    # Preserve read-only data semantics inside the disposable copy as well.
    # The host retains the independent originals and computes their hashes.
    try:
        for target in frozen:
            target.chmod(0o400)
        result = renderer(job)
    finally:
        for target in frozen:
            if target.is_file():
                target.chmod(0o600)
    files = {}
    names = ['interaction.json']
    if not inputs['interactionOnly']:
        names += ['figure.png', 'figure.svg', 'figure.pdf', 'preview.png']
        if (output / 'figure.pptx').is_file():
            names.append('figure.pptx')
    size = 0
    for name in names:
        file = output / name
        size += file.stat().st_size
        if size > 21 * 1024**2:
            raise ValueError('绘图结果超过 Windows 隔离传输上限，请减少页数或图像尺寸。')
        files[name] = base64.b64encode(file.read_bytes()).decode('ascii')
    return {'report': result, 'files': files}
