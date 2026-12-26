#!/usr/bin/env python3
"""Build the separate libquadmath source delivery from the files in the shipped source index."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / 'docs/rietveld15/libquadmath-sources.json'
LICENSE = ROOT / 'docs/GCC-LIBQUADMATH-LICENSE.txt'


def entries(inputs):
    for file in (INDEX, LICENSE):
        yield file, file.name, hashlib.sha256(file.read_bytes()).hexdigest()
    for lib in json.loads(INDEX.read_text())['libraries']:
        for source in lib['sources']:
            name = source['file']
            if name.endswith('.rb'):
                relative = 'Formula/g/' + name
            elif 'Patches/gcc/' in source['url']:
                relative = 'Patches/gcc/' + name
            else:
                relative = name
            yield inputs / name, f"gcc-{lib['version']}/{relative}", source['sha256']


def package(inputs, output):
    members = list(entries(inputs))
    with tempfile.NamedTemporaryFile(dir=output.parent, suffix='.tar') as tmp:
        with tarfile.open(fileobj=tmp, mode='w') as archive:
            for source, name, _ in members:
                info = tarfile.TarInfo(name)
                with source.open('rb') as stream:
                    info.size = os.fstat(stream.fileno()).st_size
                    archive.addfile(info, stream)
        tmp.flush()
        with tarfile.open(tmp.name, mode='r:') as archive:
            if archive.getnames() != [name for _, name, _ in members]:
                raise ValueError('Source archive inventory mismatch')
            for _, name, expected in members:
                with archive.extractfile(name) as stream:
                    h = hashlib.sha256()
                    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                        h.update(chunk)
                if h.hexdigest() != expected:
                    raise ValueError('Source checksum mismatch: ' + name)
        os.link(tmp.name, output)
        os.chmod(output, 0o644)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('inputs', type=Path, help='directory containing files downloaded from libquadmath-sources.json')
    p.add_argument('output', type=Path, help='new .tar file in an existing directory')
    args = p.parse_args()
    package(args.inputs, args.output)
