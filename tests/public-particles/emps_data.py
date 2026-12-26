"""Fetch and verify the five public EMPS images and their independent labels."""
import argparse
from hashlib import sha256
from pathlib import Path
from subprocess import run
from typing import NamedTuple

ROOT = Path(__file__).resolve().parents[2] / 'build/agent-lab-20261212/particles.nosync'
REVISION = 'dd8f86d714894fd08f3db80041893982ce058dd6'
SOURCES = (
    f'https://cdn.jsdelivr.net/gh/by256/emps@{REVISION}/',
    f'https://raw.githubusercontent.com/by256/emps/{REVISION}/',
)
DIGESTS = {
    'images/b4ab2ea927.png': '89a2c68a1042d1a81a71b8457f05f6acdd98fa9a6fc235974803c3eb9059ccb6',
    'images/04dbda93f9.png': '00416baa5567a412d27a6bead0655e0197bc0880149d5be658138f20bf0a6733',
    'segmaps/b4ab2ea927.png': '4dffdebdb01382c5cc2b677ab66317aa09378cd5e2d319a897c37d0ed29b4ebd',
    'segmaps/04dbda93f9.png': '5657097993bca01b0760a006626448c8ff3cba2ecac0e335bc2548e785607aca',
    'images/b5ba9813a4.png': '162796d84142bda70922f55a6379493afb02304ba9b13e497b1ef591ad2c075e',
    'segmaps/b5ba9813a4.png': 'dd00935a1041afb754698206ee7f918ee65ade489f48d5c63b406b2f817110f9',
    'images/8bf3782470.png': '6346f032224000b49b9fefe62061949058030cd64cd5b2f13b30e58155ba5d29',
    'segmaps/8bf3782470.png': '05c80842ccc7bfa95a5d1efd8e5b349295e9cc929d4ef9e5e9fb0d04e0b47728',
    'images/dbbbce5020.png': 'bfcd4900c60a3b4d5230abb9be28aecff02b2161ff3ccf492bd94bec08913329',
    'segmaps/dbbbce5020.png': '059f224ce3f331a384f5b83add3c03fd265ae69f84f3ab2076decbccbba860a7',
    'LICENSE': 'a5e07317e7f0f4e9e3478d977e02c9add1dd592a82bf757a8e5403d9a0eb6322',
    'metadata.csv': 'cc17a6fe0c8b74a7ae498e9d906c187e24950e7a0608382b28d65cf4aa5e0442',
    'test.csv': 'b82a5d659611c28e4d4a1cbe48b7db182c7ca5bc6eaf66455ebc06a07235d2a4',
    'train.csv': 'a0300fd74f5633a0b463adffbea5b16b0c5ce686bd96e936400211c247aa4b73',
}


class Bar(NamedTuple):
    split: str
    nm: int
    x: int
    width: int
    rows: tuple = (481, 483, 486, 488, 490)
    white: bool = False

    @property
    def nm_per_px(self):
        return self.nm / self.width


BARS = {
    'b4ab2ea927': Bar('train', 200, 549, 129),
    '04dbda93f9': Bar('test', 100, 422, 67),
    'b5ba9813a4': Bar('test', 20, 356, 141, (487, 488, 489, 490, 491, 492)),
    '8bf3782470': Bar('test', 500, 43, 118, tuple(range(489, 499)), white=True),
    'dbbbce5020': Bar('test', 500, 15, 81, (497, 498, 499, 500)),
}


HOLDOUT = ('8bf3782470', 'dbbbce5020')


def verified(root, relative, fetch=False):
    path = root / relative
    digest = DIGESTS[relative]
    if not path.exists() and fetch:
        for base in SOURCES:
            download = run(['curl', '-fsSL', '--max-time', '60', base + relative], capture_output=True)
            if download.returncode == 0 and sha256(download.stdout).hexdigest() == digest:
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open('xb') as out:
                    out.write(download.stdout)
                break
        else:
            raise OSError(f'Could not fetch verified file {relative} at revision {REVISION}')
    if sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f'SHA-256 mismatch for {path}')
    return path


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, default=ROOT)
    parser.add_argument('--offline', action='store_true', help='Only verify local files')
    args = parser.parse_args()
    for name in DIGESTS:
        print('OK', verified(args.data, name, fetch=not args.offline))
    for key, bar in BARS.items():
        if key not in (args.data / (bar.split + '.csv')).read_text().splitlines():
            raise ValueError(f'Unexpected split for {key}')
