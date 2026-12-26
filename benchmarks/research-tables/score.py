"""Compare two sets of raw replies offline. No user data or credentials needed."""
import argparse
import hashlib
import json
import math
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parent
AGENTS = ('nexo', 'codex')


def unique(items):
    data = dict(items)
    if len(items) != len(data):
        raise ValueError('duplicate JSON field')
    return data


def numeric(v):
    return type(v) in (int, float) and abs(v) <= 1e308 and math.isfinite(v)


def correct(case, run):
    if run['status'] != 'completed':
        return False
    try:
        values = json.loads(run['answer'], object_pairs_hook=unique)
    except (TypeError, ValueError):
        return False
    expected = case['expected']
    return (isinstance(values, dict) and values.keys() == expected.keys()
            and all(numeric(values[k]) and abs(values[k] - v) <= case['tolerance'][k]
                    for k, v in expected.items()))


def score(path, blind=False):
    cases = {}
    directories = (ROOT/'blind',) if blind else (ROOT, ROOT/'fresh')
    splits = ('blind',) if blind else ('dev', 'holdout', 'fresh', 'all')
    for directory in directories:
        for case in json.loads((directory/'manifest.json').read_text(encoding='utf-8')):
            if case['id'] in cases or case['split'] not in splits or case['split'] == 'all':
                raise ValueError(f"duplicate task or unexpected split {case['id']}")
            digest = hashlib.sha256((directory/case['csv']).read_bytes()).hexdigest()
            question = hashlib.sha256(case['question'].encode()).hexdigest()
            cases[case['id']] = (case, digest, question)
    if len(cases) != (3 if blind else 12):
        raise ValueError('incomplete task manifest')
    runs = {}
    for raw in path.read_text(encoding='utf-8').splitlines():
        row = json.loads(raw, object_pairs_hook=unique)
        key = (row['id'], row['agent'])
        if key in runs or key[0] not in cases or key[1] not in AGENTS:
            raise ValueError(f'duplicate or unknown run {key}')
        case, digest, question = cases[key[0]]
        if (row['sha256'], row['questionSha256']) != (digest, question):
            raise ValueError(f'CSV or question mismatch {key}')
        if not numeric(row['elapsed']) or row['elapsed'] <= 0:
            raise ValueError(f'invalid elapsed seconds {key}')
        runs[key] = (correct(case, row), row['elapsed'])
    if len(runs) != len(cases) * len(AGENTS):
        raise ValueError('include a result for every task and agent, including errors and timeouts')
    for split in splits:
        ids = [k for k, (case, _, _) in cases.items() if split == 'all' or case['split'] == split]
        paired = [k for k in ids if all(runs[k, a][0] for a in AGENTS)]
        for agent in AGENTS:
            n = sum(runs[k, agent][0] for k in ids)
            times = [runs[k, agent][1] for k in paired]
            median = f'{statistics.median(times):.3f}s' if times else 'n/a'
            print(f'{split:8} {agent:6} correct {n}/{len(ids)}  paired {len(times)}  median {median}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('results', type=Path)
    parser.add_argument('--blind', action='store_true', help='score only the three blind tasks')
    args = parser.parse_args()
    score(args.results, blind=args.blind)
