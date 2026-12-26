"""Assemble an offline EMPS audit from predictions and saved score.py reports."""
import argparse
from base64 import b64encode
from contextlib import contextmanager
from hashlib import sha256
import json
import math
from pathlib import Path

import numpy as np

from emps_data import BARS, DIGESTS, HOLDOUT, ROOT, Bar, verified
from score import compare, matches, read_prediction, reference, reference_masks

SAMPLES = {
    'b4ab2ea927': ('开发图', '10.1016/j.cej.2019.122175', 1),
    '04dbda93f9': ('光照梯度复测', '10.1016/j.porgcoat.2019.05.018', 1),
    'b5ba9813a4': ('困难图复测', '10.1016/j.jpowsour.2017.01.058', 2),
    '8bf3782470': ('原留出 A · 修复复测', '10.1016/j.nanoen.2019.03.008', '2C'),
    'dbbbce5020': ('原留出 B · 修复复测', '10.1016/j.actbio.2019.04.023', '1B'),
    '627acee9c4': ('独立抽查 A · 金基纳米材料', '10.1016/j.msec.2017.04.127', '1a'),
    '2cd773d930': ('独立抽查 B · 石墨烯与金颗粒', '10.1016/j.bios.2016.09.003', '2b'),
}


# Kept separate from emps_data.py so none of these images enter development tests.
INDEPENDENT = {
    '627acee9c4': Bar('test', 50, 12, 74, (493, 494, 495)),
    '2cd773d930': Bar('test', 50, 11, 46, (498, 499, 500, 501), white=True),
}
INDEPENDENT_DIGESTS = {
    'images/627acee9c4.png': 'cbe92561b26b8a1f35d0ee3b40c58ea4e67a8826829aa33cb15129f53c51ba7c',
    'segmaps/627acee9c4.png': 'beb7240d177f66b531aeeee3552c9aaa32bb7cce39c05c9b11909a083e531c24',
    'images/2cd773d930.png': '5c0930d8289b3fd21118c3d4cb0199ed226818bcbcfef8ccb2a3792078c2f83e',
    'segmaps/2cd773d930.png': 'c2d9037da23f786160f1e7f39d8c07d1d6c5c8a2f0d847d8b3c9b8da068ac91a',
}
SUITES = {
    'suite-final.json': 'a1ddf85c878cacbe4c22482589a4b8b7067266dbe9ac99abf4ab0ef682775296',
    'suite-independent.json': 'dc3a40c0f5289e5955e4b85d4a9185628b76531e7fbdc1504d4628d2c95d68b2',
}


@contextmanager
def independent_sources():
    """Scope the extra image IDs to explicit combined-report generation."""
    prior_bars, prior_digests = BARS.copy(), DIGESTS.copy()
    try:
        BARS.update(INDEPENDENT)
        DIGESTS.update(INDEPENDENT_DIGESTS)
        yield
    finally:
        BARS.clear()
        BARS.update(prior_bars)
        DIGESTS.clear()
        DIGESTS.update(prior_digests)


def suite_cases(directory, data, independent):
    # Only these two recorded suites establish the split and the v3 attribution.
    cases = []
    for filename, digest in SUITES.items():
        content = (directory / filename).read_bytes()
        if sha256(content).hexdigest() != digest:
            raise ValueError(f'原始测评清单已改变 {filename}')
        rows = json.loads(content)
        fresh = filename == 'suite-independent.json'
        expected = set(INDEPENDENT) if fresh else set(SAMPLES) - set(INDEPENDENT)
        if {row['id'] for row in rows} != expected or len(rows) != len(expected):
            raise ValueError(f'测评图片不完整 {filename}')
        for row in rows:
            folder = directory / row['path']
            case = build_case(independent if fresh else data, row['id'],
                              folder / 'measurements.json', folder / 'score.json')
            if case['score'] != row['score']:
                raise ValueError(f'清单与实际测量评分不一致 {row["id"]}')
            case['source'] = {'suite': filename, 'run': row['path'], 'sha256': digest}
            cases.append(case)
    return cases


def boundary(binary):
    """Exact pixel borders as SVG segments, in image edge coordinates."""
    result = []
    for axis, step in ((binary, 'h'), (binary.T, 'v')):
        edges = axis[:-1] != axis[1:]
        # All included instances are guaranteed to be clear of the image border.
        for i in np.flatnonzero(edges.any(axis=1)):
            starts, ends = np.flatnonzero(np.diff(edges[i], prepend=False, append=False)).reshape(-1, 2).T
            for a, b in zip(starts, ends):
                x, y = (a, i + 1) if step == 'h' else (i + 1, a)
                result.append(f'M{x} {y}{step}{b-a}')
    return ''.join(result)


def build_case(root, key, prediction, scored):
    key = Path(key).stem
    if key not in BARS:
        raise ValueError(f'Unknown EMPS image {key}')
    prediction, scored = Path(prediction), Path(scored)
    shape, truth = reference(root, key)
    labels, included = reference_masks(root, key)
    pred, summary = read_prediction(prediction, shape)
    computed = compare(key, truth, pred, summary)
    saved = json.loads(scored.read_text(encoding='utf-8-sig'))
    if saved != computed:
        raise ValueError(f'{key} 的评分与当前预测不一致，请用 score.py 重新核验')
    i, j, _ = matches(key, truth, pred)
    links = dict(zip(i.tolist(), j.tolist()))
    raw = verified(root, f'images/{key}.png').read_bytes()
    return {
        'key': key, 'holdout': key in HOLDOUT, 'independent': key in INDEPENDENT,
        'role': SAMPLES[key][0], 'paper': SAMPLES[key][1], 'figure': SAMPLES[key][2],
        'height': shape[0], 'width': shape[1],
        'scale': BARS[key]._asdict(), 'score': computed,
        'image': b64encode(raw).decode('ascii'),
        'digests': {'原图': sha256(raw).hexdigest(), '逐粒预测': sha256(prediction.read_bytes()).hexdigest(),
                    '评分文件': sha256(scored.read_bytes()).hexdigest()},
        'pred': pred.tolist(), 'truth': truth.tolist(),
        'paired': [links.get(index) for index in range(len(truth))],
        'paths': [boundary(labels == label) for label in included],
    }


def render(cases):
    if len(set(data['key'] for data in cases)) != len(cases):
        raise ValueError('请为每张图提供一组独立结果')
    cases = sorted(cases, key=lambda case: list(SAMPLES).index(case['key']))
    # Independent axes preserve detail when diameters differ by orders of magnitude.
    for case in cases:
        highest = max(row[2] for kind in ('truth', 'pred') for row in case[kind])
        unit = 10.0 ** math.floor(math.log10(highest / 8))
        step = next(m * unit for m in (1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10) if 8 * m * unit >= highest)
        edges = np.arange(9) * step
        case['edges'] = [float(f'{value:.6g}') for value in edges]
        case['hist'] = {kind: np.histogram(np.array(case[kind])[:, 2], bins=edges)[0].tolist()
                        for kind in ('truth', 'pred')}
    payload = {'cases': cases}
    encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')).replace('<', r'\u003c')
    return Path(__file__).with_name('report.html').read_text(encoding='utf-8').replace('__EMPS_DATA__', encoded)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, default=ROOT)
    parser.add_argument('--independent-data', type=Path, default=ROOT.parent / 'blind.nosync')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--case', action='append', nargs=3, metavar=('IMAGE', 'PREDICTION', 'SCORE'))
    group.add_argument('--suite-dir', type=Path, help='Verify the recorded v3 development and independent suites')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.output.suffix.lower() != '.html' or args.output.resolve() == Path(__file__).with_suffix('.html').resolve():
            raise ValueError('请选择独立的 .html 报告文件')
        if args.suite_dir:
            with independent_sources():
                cases = suite_cases(args.suite_dir, args.data, args.independent_data)
        else:
            cases = [build_case(args.data, *item) for item in args.case]
        html = render(cases)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(html, encoding='utf-8')
        print(args.output.resolve())
    except (OSError, ArithmeticError, TypeError, ValueError, KeyError) as exc:
        parser.error(str(exc))


if __name__ == '__main__':
    main()
