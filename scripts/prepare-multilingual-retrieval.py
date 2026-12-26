"""Install the pinned offline E5 export used by the research workspace."""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import tempfile
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'resources/retrieval/multilingual-e5-small.json'
MODEL_DIR = Path('work/retrieval/multilingual-e5-small')


def verified(path, entry):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != entry['bytes']:
        return False
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest() == entry['sha256']


@contextmanager
def source(name, entry, manifest, local_source):
    if local_source is not None:
        with (local_source / name).open('rb') as stream:
            yield stream
    else:
        url = f"https://huggingface.co/{manifest['export']}/resolve/{manifest['revision']}/{entry['source']}"
        with urlopen(url, timeout=90) as response:
            yield response


def prepare(destination, local_source=None):
    manifest = json.loads(MANIFEST.read_text())
    entries = manifest['files']
    if all(verified(destination / name, entry) for name, entry in entries.items()):
        return
    staging_parent = ROOT / 'build/retrieval-assets'
    staging_parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=staging_parent) as temp:
        staging = Path(temp)
        for name, entry in entries.items():
            with source(name, entry, manifest, local_source) as stream, (staging / name).open('wb') as out:
                remaining = entry['bytes']
                while remaining:
                    block = stream.read(min(1024 * 1024, remaining))
                    if not block:
                        break
                    out.write(block)
                    remaining -= len(block)
                if remaining or stream.read(1):
                    raise ValueError('Unexpected asset size: ' + name)
            if not verified(staging / name, entry):
                raise ValueError('Unexpected asset checksum: ' + name)
        # Both inputs are verified before touching the installed set. Concurrent
        # installs of this revision publish identical bytes with atomic renames.
        destination.mkdir(parents=True, exist_ok=True)
        for name in entries:
            (staging / name).replace(destination / name)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--from-directory', type=Path, help='Use a previously downloaded model.onnx and sentencepiece.model')
    args = parser.parse_args()
    prepare(ROOT / MODEL_DIR, args.from_directory)
    print(ROOT / MODEL_DIR)
