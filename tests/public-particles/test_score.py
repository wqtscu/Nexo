"""Scorer regressions. These use labels directly and never run a particle tool."""
from pathlib import Path
from tempfile import TemporaryDirectory
import ast
import csv
import json
import unittest

import numpy as np
from emps_data import BARS, HOLDOUT, ROOT, verified
from score import compare, read_prediction, reference


class ScoreTests(unittest.TestCase):
    def setUp(self):
        self.image = 'b4ab2ea927'
        self.shape, self.truth = reference(ROOT, self.image)

    def test_frozen_holdout_ranking(self):
        """Reproduce the selection using only the authors' split and original polygons."""
        test = set(verified(ROOT, 'test.csv').read_text().splitlines())
        ranks = []
        with verified(ROOT, 'metadata.csv').open(encoding='utf-8', newline='') as stream:
            for row in csv.DictReader(stream):
                key = Path(row['filename']).stem
                if key not in test:
                    continue
                regions = ast.literal_eval(row['regions'])
                if len(regions) < 8:
                    continue
                diameters, circularity = [], []
                for item in regions:
                    shape = item['shape_attributes']
                    if 'all_points_x' not in shape:
                        break
                    x = np.asarray(shape['all_points_x'])
                    y = np.asarray(shape['all_points_y'])
                    area = abs(x @ np.roll(y, 1) - y @ np.roll(x, 1)) / 2
                    length = np.hypot(x - np.roll(x, 1), y - np.roll(y, 1)).sum()
                    if min(area, length) <= 0:
                        break
                    diameters.append(2 * np.sqrt(area / np.pi))
                    circularity.append(4 * np.pi * area / length**2)
                if len(diameters) == len(regions) and np.median(circularity) > .88:
                    ranks.append((np.std(diameters) / np.mean(diameters), key))
        self.assertEqual(tuple(key for _, key in sorted(ranks)[:2]), HOLDOUT)

    def test_complete_instances_and_order(self):
        for key, expected in [('b4ab2ea927', 17), ('04dbda93f9', 25), ('b5ba9813a4', 20),
                              ('8bf3782470', 7), ('dbbbce5020', 14)]:
            _, truth = reference(ROOT, key)
            self.assertEqual(len(truth), expected)
            report = compare(key, truth, truth[::-1], None)
            self.assertTrue(report['passed'])
            self.assertEqual(report['instance_f1'], 1)

    def test_duplicates_do_not_inflate_hits(self):
        pred = np.repeat(self.truth, 2, axis=0)
        result = compare(self.image, self.truth, pred, None)
        self.assertEqual(result['matched'], len(self.truth))
        self.assertEqual(result['false_positive'], len(self.truth))
        self.assertFalse(result['passed'])

    def test_correct_summary_but_wrong_centers(self):
        pred = self.truth.copy()
        pred[:, :2] = 0
        result = compare(self.image, self.truth, pred, None)
        self.assertTrue(result['checks']['d50'])
        self.assertTrue(result['checks']['count'])
        self.assertEqual(result['matched'], 0)
        self.assertFalse(result['passed'])
        json.dumps(result, allow_nan=False)

    def test_large_diameter_bias(self):
        pred = self.truth.copy()
        pred[:, 2] *= 1.25
        result = compare(self.image, self.truth, pred, None)
        self.assertFalse(result['checks']['d50'])
        self.assertFalse(result['checks']['matched_diameter'])

    def test_summary_must_agree(self):
        summary = {'count': len(self.truth), 'nm_per_px': BARS[self.image].nm_per_px,
                   'd50_nm': float(np.median(self.truth[:, 2]))}
        self.assertTrue(compare(self.image, self.truth, self.truth, summary)['passed'])
        for name in summary:
            wrong = dict(summary)
            wrong[name] *= 1.03
            self.assertFalse(compare(self.image, self.truth, self.truth, wrong)['passed'])

    def test_schema_and_ranges(self):
        with TemporaryDirectory(dir=ROOT) as folder:
            path = Path(folder) / 'prediction.json'
            row = dict(zip(('x_px', 'y_px', 'diameter_nm'), self.truth[0]))
            data = {'count': 1, 'nm_per_px': 1.55, 'd50_nm': row['diameter_nm'], 'particles': [row]}
            path.write_text(json.dumps(data))
            points, summary = read_prediction(path, self.shape)
            np.testing.assert_array_equal(points, self.truth[:1])
            self.assertEqual(summary['count'], 1)
            for bad in ({'x_px': -1}, {'x_px': self.shape[1]}, {'y_px': float('nan')},
                        {'diameter_nm': 0}, {'diameter_nm': True}):
                path.write_text(json.dumps({**data, 'particles': [{**row, **bad}]}))
                with self.assertRaises(ValueError):
                    read_prediction(path, self.shape)
            path = path.with_suffix('.csv')
            with path.open('w', newline='') as stream:
                csv.writer(stream).writerows([row.keys(), row.values()])
            points, summary = read_prediction(path, self.shape)
            np.testing.assert_array_equal(points, self.truth[:1])
            self.assertIsNone(summary)


if __name__ == '__main__':
    unittest.main()
