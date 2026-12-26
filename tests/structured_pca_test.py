"""Synthetic, in-memory PCA tests. Never opens user research data."""
import copy
import json
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from structured_pca import MAX_ROWS, calculate


class StructuredPCATests(unittest.TestCase):
    def rows(self):
        return [{'x': x, 'y': 2 * x} for x in (1, 2, 3)]

    def run_pca(self, rows=None, features=None, units=None):
        return calculate(self.rows() if rows is None else rows,
                         ['x', 'y'] if features is None else features,
                         {} if units is None else units)

    def test_exact_rank_one_and_schema(self):
        result = self.run_pca()
        np.testing.assert_allclose(result['explainedVarianceRatio'], [1, 0], atol=1e-28)
        np.testing.assert_allclose(result['components'][0], [2 ** -.5] * 2)
        np.testing.assert_allclose(result['scores'], [[-2 ** .5, 0], [0, 0], [2 ** .5, 0]], atol=1e-14)
        np.testing.assert_allclose(result['means'], [2, 4])
        np.testing.assert_allclose(result['scales'], [1, 2])
        np.testing.assert_allclose(result['loadings'], np.array(result['components']).T)
        self.assertEqual(result['rowIndices'], [0, 1, 2])
        self.assertEqual(result['status'], 'ok')
        self.assertFalse(result['predictiveValidation'])
        self.assertFalse(result['modelTrained'])
        json.dumps(result, allow_nan=False)

    def test_complete_case_and_numeric_strings(self):
        rows = [self.rows()[0], {'x': None, 'y': 7}, self.rows()[1],
                {'y': 8}, {'x': ' ', 'y': 9}, {'x': '3', 'y': '6'}]
        before = copy.deepcopy(rows)
        result = self.run_pca(rows)
        self.assertEqual(result['rowIndices'], [0, 2, 5])
        self.assertEqual((result['inputRows'], result['completeRows'], result['excludedRows']), (6, 3, 3))
        self.assertEqual(rows, before)
        with self.assertRaisesRegex(ValueError, '至少需要 3 行'):
            self.run_pca([{'x': None, 'y': 2}] + self.rows()[:2])

    def test_unit_scale_invariance(self):
        rows = [{'x': x, 'y': y} for x, y in [(1, 8), (2, 4), (4, 3), (9, 6)]]
        first = self.run_pca(rows, units={'x': 'g', 'y': 's'})
        second = self.run_pca([{'x': r['x'] * 1000, 'y': r['y']} for r in rows], units={'x': 'mg', 'y': 's'})
        np.testing.assert_allclose(first['scores'], second['scores'], atol=1e-12)
        np.testing.assert_allclose(first['explainedVarianceRatio'], second['explainedVarianceRatio'])
        self.assertEqual(second['units'], {'x': 'mg', 'y': 's'})

    def test_stable_sign_and_projection(self):
        rows = [{'x': x, 'y': y, 'z': z} for x, y, z in [(1, 9, 3), (2, 4, 5), (4, 6, 2), (8, 2, 10)]]
        result = self.run_pca(rows, ['x', 'y', 'z'])
        self.assertEqual(result, self.run_pca(rows, ['x', 'y', 'z']))
        components = np.array(result['components'])
        for component in components:
            self.assertGreater(component[np.argmax(np.abs(component))], 0)
        standardized = (np.array([[r[f] for f in result['features']] for r in rows]) - result['means']) / result['scales']
        np.testing.assert_allclose(result['scores'], standardized @ components.T, atol=1e-12)
        np.testing.assert_allclose(components @ components.T, np.eye(2), atol=1e-12)

    def test_constant_duplicate_and_bad_features(self):
        for features in ([], ['x'], ['x', 'x'], ['x', ''], ['x', 1], 'xy', [str(i) for i in range(21)]):
            with self.subTest(features=features), self.assertRaises(ValueError):
                self.run_pca(features=features)
        with self.assertRaisesRegex(ValueError, '常量'):
            self.run_pca([{'x': x, 'y': 1} for x in (1, 2, 3)])
        with self.assertRaisesRegex(ValueError, '完全重复'):
            self.run_pca([{'x': x, 'y': x} for x in (1, 2, 3)])

    def test_non_numeric_nonfinite_and_bounds(self):
        for bad in (True, False, 'abc', 'NaN', float('nan'), float('inf'), '-inf', {}, [], 10 ** 400):
            rows = self.rows()
            rows[0]['x'] = bad
            with self.subTest(value=str(bad)), self.assertRaises(ValueError):
                self.run_pca(rows)
        for rows in ([], self.rows()[:2], self.rows() * (MAX_ROWS // 3 + 1), [None] * 3, {}):
            with self.assertRaises(ValueError):
                self.run_pca(rows)
        with self.assertRaises(ValueError):
            self.run_pca(units={'x': 42})
        # A missing cell must not conceal an invalid value elsewhere in its row.
        with self.assertRaises(ValueError):
            self.run_pca(self.rows() + [{'x': None, 'y': float('inf')}])

    def test_numerical_scale_guards(self):
        for values in ([1, 1 + 1e-15, 1 + 2e-15], [1e-320, 2e-320, 3e-320], [-1.7e308, 1.7e308, -1.7e308, 1.7e308]):
            with self.subTest(values=values), self.assertRaises(ValueError):
                self.run_pca([{'x': x, 'y': i} for i, x in enumerate(values)])
        result = self.run_pca([{'x': x * 1e200, 'y': x * 1e-200} for x in (1, 2, 3)])
        np.testing.assert_allclose(result['explainedVarianceRatio'], [1, 0], atol=1e-28)


if __name__ == '__main__':
    unittest.main()
