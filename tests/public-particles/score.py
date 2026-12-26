"""Offline one-to-one comparison against EMPS instance masks. No model calls."""
import argparse
import csv
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment

from emps_data import BARS, ROOT, verified


def reference_masks(root, image):
    bar = BARS[image]
    with Image.open(verified(root, f'images/{image}.png')) as original:
        gray = np.asarray(original.convert('L'))
    with Image.open(verified(root, f'segmaps/{image}.png')) as mask:
        labels = np.asarray(mask)
    if labels.shape != gray.shape:
        raise ValueError('Image and mask differ in size')
    for y in bar.rows:
        # Inclusive run, checked against both shoulders of the printed bar.
        pixels = gray[y, bar.x-1:bar.x+bar.width+1]
        row = (pixels > 195) if bar.white else (pixels < 70)
        if row[0] or row[-1] or not row[1:-1].all():
            raise ValueError(f'Scale bar check failed at y={y}')
    excluded = np.unique(np.concatenate((labels[[0, -1]].ravel(), labels[:, [0, -1]].ravel(), [0])))
    return labels, np.setdiff1d(np.unique(labels), excluded)


def reference(root, image):
    labels, included = reference_masks(root, image)
    particles = []
    for label in included:
        y, x = np.nonzero(labels == label)
        particles.append((x.mean(), y.mean(), 2 * math.sqrt(len(x) / math.pi) * BARS[image].nm_per_px))
    return labels.shape, np.array(particles)


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError('Expected a number')
    result = float(value)
    if not math.isfinite(result):
        raise ValueError('Non-finite value')
    return result


def read_prediction(path, shape):
    with path.open(encoding='utf-8-sig', newline='') as stream:
        if path.suffix.lower() == '.csv':
            rows, summary = list(csv.DictReader(stream)), None
        else:
            data = json.load(stream)
            if not isinstance(data, dict):
                raise ValueError('Expected a JSON object')
            rows = data['particles']
            summary = {k: number(data[k]) for k in ('count', 'd50_nm', 'nm_per_px')}
    if not isinstance(rows, list) or not rows:
        raise ValueError('No particle records')
    points = np.array([[number(row[key]) for key in ('x_px', 'y_px', 'diameter_nm')] for row in rows])
    height, width = shape
    if (points[:, :2] < 0).any() or (points[:, :2] >= [width, height]).any():
        raise ValueError('Center outside original image')
    if not (points[:, 2] > 0).all():
        raise ValueError('Non-positive particle diameter')
    return points, summary


def matches(image, truth, pred):
    scale = BARS[image].nm_per_px
    with np.errstate(over='raise', invalid='raise'):
        dx, dy = (truth[:, None, :2] - pred[None, :, :2]).transpose(2, 0, 1)
        displacement = np.hypot(dx, dy) * scale / truth[:, None, 2]
        errors = np.abs(pred[None, :, 2] / truth[:, None, 2] - 1)
        valid = (displacement <= .35) & (errors <= .40)
        # Any invalid pair costs more than the sum of all valid-pair costs.
        costs = np.where(valid, displacement + errors, len(truth) + 1)
        i, j = linear_sum_assignment(costs)
        keep = valid[i, j]
        return i[keep], j[keep], errors[i, j][keep]


def compare(image, truth, pred, summary):
    scale = BARS[image].nm_per_px
    with np.errstate(over='raise', invalid='raise'):
        _, _, matched_errors = matches(image, truth, pred)
        hits = len(matched_errors)
        matched_error = float(np.median(matched_errors)) if hits else None
        f1 = 2 * hits / (len(pred) + len(truth))
        count_error = abs(len(pred) - len(truth)) / len(truth)
        expected, measured = (float(np.median(a[:, 2])) for a in (truth, pred))
        d50_error = abs(measured - expected) / expected
    checks = {
        'instance_f1': f1 >= .80,
        'count': count_error <= .20,
        'd50': d50_error <= .15,
        'matched_diameter': matched_error is not None and matched_error <= .15,
    }
    if summary is not None:
        checks.update(reported_count=summary['count'] == len(pred),
                      reported_d50=abs(summary['d50_nm'] - measured) <= .01 * measured,
                      calibration=abs(summary['nm_per_px'] - scale) <= .01 * scale)
    return {
        'image': image, 'split': BARS[image].split, 'passed': all(checks.values()),
        'checks': checks, 'nm_per_px': scale, 'reported': summary,
        'reference': {'count': len(truth), 'd50_nm': expected},
        'prediction': {'count': len(pred), 'd50_nm': measured},
        'matched': hits, 'false_positive': len(pred) - hits, 'missed': len(truth) - hits,
        'instance_f1': f1, 'count_rel_error': count_error, 'd50_rel_error': d50_error,
        'median_matched_diameter_rel_error': matched_error,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True, type=lambda f: Path(f).stem, choices=BARS)
    parser.add_argument('--prediction', required=True, type=Path)
    parser.add_argument('--data', type=Path, default=ROOT)
    args = parser.parse_args()
    try:
        shape, truth = reference(args.data, args.image)
        pred, reported = read_prediction(args.prediction, shape)
        report = compare(args.image, truth, pred, reported)
        print(json.dumps(report, indent=2, allow_nan=False))
        return 0 if report['passed'] else 1
    except (OSError, ValueError, TypeError, KeyError, ArithmeticError, csv.Error) as exc:
        print(json.dumps({'passed': False, 'error': str(exc)}, ensure_ascii=False))
        return 2


if __name__ == '__main__':
    sys.exit(main())
