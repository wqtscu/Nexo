"""Fetch and verify the public snapshots shared with the research-tables benchmark."""
import hashlib
import json
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOCK = json.loads((ROOT.parent / 'research-tables' / 'sources.lock.json').read_text(encoding='utf-8'))
IDS = (464, 551, 501, 851, 426021980)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def prepare(raw, offline):
    def one(uid):
        src = LOCK[str(uid)]
        path = raw / f'{uid}.zip'
        if not path.exists() and not offline:
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(src['url'], timeout=100) as f:
                        data = f.read(src['bytes'] + 1)
                    if sha(data) != src['sha256']:
                        raise ValueError(f'Snapshot changed for source {uid}')
                    path.write_bytes(data)
                    break
                except OSError:
                    if attempt == 2:
                        raise
                    time.sleep(1 << attempt)
        if not path.exists() or sha(path.read_bytes()) != src['sha256']:
            raise ValueError(f'Missing or invalid archive {path}')
        print('Verified', uid, flush=True)

    raw.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(one, IDS))
