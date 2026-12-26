"""Score one answer per task and label. Labels never influence the scoring rule."""
import argparse
import hashlib
import json
import re
import sys
from decimal import Decimal, DecimalException
from pathlib import Path


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate JSON key')
    return obj


def reject_constant(_):
    raise ValueError('non-finite JSON value')


def parse(text):
    return json.loads(text, object_pairs_hook=unique, parse_constant=reject_constant,
                      parse_int=Decimal, parse_float=Decimal)


def number(value):
    return isinstance(value, Decimal) and value.is_finite()


def load_cases(path):
    cases = {}
    for case in parse(path.read_text(encoding='utf-8')):
        key = case['id']
        ref, tol = case['expected'], case['tolerance']
        if (not isinstance(key, str) or not key.strip() or key in cases or not ref
                or 'diagnosis' in ref or ref.keys() != tol.keys()
                or not all(number(ref[k]) and number(tol[k]) and tol[k] >= 0 for k in ref)):
            raise ValueError('invalid or duplicate manifest entry')
        if not all(re.fullmatch('[0-9a-f]{64}', case[k]) for k in ('sha256', 'questionSha256')):
            raise ValueError(f'invalid digest for {key}')
        if hashlib.sha256(case['question'].encode()).hexdigest() != case['questionSha256']:
            raise ValueError(f'question mismatch for {key}')
        csv = (path.parent / case['csv']).resolve()
        if not csv.is_relative_to(path.parent.resolve()) or hashlib.sha256(csv.read_bytes()).hexdigest() != case['sha256']:
            raise ValueError(f'CSV mismatch for {key}')
        cases[key] = case
    if not cases:
        raise ValueError('empty manifest')
    return cases


def assess(case, row):
    ref, tol = case['expected'], case['tolerance']

    def result(reason, passed=()):
        return dict(reason=reason, numbers_correct=len(passed), numbers_total=len(ref),
                    task_correct=reason == 'correct', correct_keys=list(passed))

    if row is None:
        return result('missing')
    if any(row.get(k) != case[k] for k in ('sha256', 'questionSha256')):
        return result('hash_mismatch')
    if row.get('status') != 'completed':
        return result('not_completed')
    if not isinstance(row.get('answer'), str):
        return result('invalid_json')
    try:
        obj = parse(row['answer'])
    except (ValueError, DecimalException, RecursionError):
        return result('invalid_json')
    if not isinstance(obj, dict) or obj.keys() != ref.keys() | {'diagnosis'}:
        return result('invalid_keys')
    if not isinstance(obj['diagnosis'], str) or not obj['diagnosis'].strip():
        return result('invalid_diagnosis')
    passed = [k for k,v in ref.items() if number(obj[k]) and v-tol[k] <= obj[k] <= v+tol[k]]
    return result('correct' if len(passed) == len(ref) else 'numeric_mismatch', passed)


def score(cases, lines, agents=None):
    runs = {}
    labels = set(agents or ())
    if agents and (len(agents) != len(labels) or not all(a.strip() for a in agents)):
        raise ValueError('invalid or duplicate agent label')
    for n, line in enumerate(lines, 1):
        row = parse(line)
        key, label = row['id'], row['agent']
        if (key not in cases or not isinstance(label, str) or not label.strip()
                or (agents and label not in labels) or (key, label) in runs):
            raise ValueError(f'duplicate or unknown task or label at line {n}')
        labels.add(label)
        runs[key, label] = row
    if not labels:
        raise ValueError('specify --agents for an empty results file')
    summary = {}
    for label in sorted(labels):
        checks = {k: assess(c, runs.get((k, label))) for k,c in cases.items()}
        summary[label] = dict(numbers_correct=sum(r['numbers_correct'] for r in checks.values()),
                              numbers_total=sum(r['numbers_total'] for r in checks.values()),
                              tasks_correct=sum(r['task_correct'] for r in checks.values()),
                              tasks_total=len(checks), cases=checks)
    return {'agents': summary}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('results', type=Path)
    parser.add_argument('--manifest', type=Path, default=Path(__file__).resolve().parent/'corpus'/'manifest.json')
    parser.add_argument('--agents', nargs='+', help='include these labels even if a whole run is missing')
    args = parser.parse_args()
    try:
        with args.results.open(encoding='utf-8') as stream:
            report = score(load_cases(args.manifest), stream, args.agents)
    except (ValueError, TypeError, KeyError, AttributeError, OSError, DecimalException, RecursionError) as error:
        print(json.dumps({'error': str(error)}), file=sys.stderr)
        sys.exit(2)
    print(json.dumps(report, allow_nan=False))
