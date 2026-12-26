"""Validate report data, label boundaries and traceability without invoking an Agent."""
from base64 import b64decode
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from report import BARS, ROOT, boundary, build_case, render, independent_sources, suite_cases
from score import compare, reference


class ReportTests(unittest.TestCase):
    def fixtures(self, folder):
        for key in BARS:
            _, truth = reference(ROOT, key)
            # Include a deliberately incomplete prediction in this UI regression.
            pred = truth if BARS[key].split == 'train' else truth[::2]
            summary = {'count': len(pred), 'nm_per_px': BARS[key].nm_per_px,
                       'd50_nm': float(np.median(pred[:, 2]))}
            rows = [dict(zip(('x_px', 'y_px', 'diameter_nm'), row)) for row in pred]
            prediction = Path(folder) / f'{key}.json'
            score = Path(folder) / f'{key}-score.json'
            prediction.write_text(json.dumps({**summary, 'particles': rows}))
            score.write_text(json.dumps(compare(key, truth, pred, summary)))
            yield key, prediction, score

    @unittest.skipUnless((ROOT.parent / 'qa.nosync' / 'suite-independent.json').is_file(),
                         'Local frozen run records are required')
    def test_recorded_independent_results_stay_separate(self):
        before = BARS.copy()
        with independent_sources():
            cases = suite_cases(ROOT.parent / 'qa.nosync', ROOT, ROOT.parent / 'blind.nosync')
        self.assertEqual(BARS, before)
        self.assertEqual(len([case for case in cases if not case['independent']]), 5)
        fresh = [case for case in cases if case['independent']]
        self.assertEqual([case['key'] for case in fresh], ['627acee9c4', '2cd773d930'])
        self.assertEqual([case['score']['missed'] for case in fresh], [4, 19])
        self.assertTrue(all(case['score']['passed'] for case in fresh))
        html = render(cases)
        self.assertIn('v2 留出首测 · 0 / 2 张通过', html)
        self.assertIn('v3 · 独立抽查', html)
        self.assertIn('v3 · 已知图像复测', html)

    def test_pixel_boundaries(self):
        mask = np.zeros((3, 4), dtype=bool)
        mask[1, 1:3] = True
        self.assertEqual(boundary(mask), 'M1 1h2M1 2h2M1 1v1M3 1v1')

    def test_mismatched_reports_rejected(self):
        with TemporaryDirectory(dir=ROOT) as folder:
            first, second, *_ = self.fixtures(folder)
            with self.assertRaisesRegex(ValueError, '不一致'):
                build_case(ROOT, first[0], first[1], second[2])

    def test_standalone_report(self):
        with TemporaryDirectory(dir=ROOT) as folder:
            samples = [build_case(ROOT, *parts) for parts in self.fixtures(folder)]
            html = render(samples)
            self.assertNotIn('__EMPS_DATA__', html)
            self.assertNotIn('<script src=', html)
            self.assertEqual([item['score']['passed'] for item in samples], [True, False, False, False, False])
            self.assertIn('光照梯度复测', html)
            self.assertIn('困难图复测', html)
            self.assertIn('原留出 A · 修复复测', html)
            self.assertIn('原留出 B · 修复复测', html)
            self.assertEqual([case['key'] for case in samples if case['holdout']], ['8bf3782470', 'dbbbce5020'])
            self.assertNotIn('原留出 A · 修复复测', render(samples[:3]))
            self.assertEqual(render(list(reversed(samples))), html)
            self.assertLess(samples[2]['edges'][-1], samples[0]['edges'][-1])
            for item in samples:
                self.assertEqual(b64decode(item['image']), (ROOT / 'images' / (item['key'] + '.png')).read_bytes())
                self.assertEqual(len(item['paths']), len(item['truth']))
                self.assertEqual(sum(x is not None for x in item['paired']), item['score']['matched'])
                for group in ('truth', 'pred'):
                    self.assertEqual(sum(item['hist'][group]), len(item[group]))
                self.assertIn(item['image'], render([item]))
            with self.assertRaises(ValueError):
                render(samples[:1] * 2)


if __name__ == '__main__':
    unittest.main()
