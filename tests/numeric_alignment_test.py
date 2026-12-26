import sys, unittest, math
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from numeric_alignment import match_numeric_sequence as match

class NumericAlignment(unittest.TestCase):
    def test_unique_optical_calibration(self):
        result = match([90, 8, 2, 7, 4, 20], [2.001, 6.999, 4.002], atol=.003)
        self.assertEqual(result['reference_indices'], [2, 3, 4])
        self.assertEqual(result['matched_count'], 3)
        self.assertTrue(result['unique'])
    def test_same_length_does_not_prove_match(self):
        with self.assertRaisesRegex(ValueError, 'No numeric'):
            match([1, 2, 3], [8, 9, 10], atol=.01)
    def test_duplicate_sequence_is_ambiguous(self):
        with self.assertRaisesRegex(ValueError, 'Ambiguous'):
            match([1, 2, 1, 2, 1], [1, 2, 1], atol=0)
    def test_reverse_is_explicit(self):
        with self.assertRaisesRegex(ValueError, 'No numeric'):
            match([8, 1, 4, 2, 9], [2, 4, 1], atol=0)
        self.assertEqual(match([8, 1, 4, 2, 9], [2, 4, 1], atol=0, allow_reverse=True)['reference_indices'], [3, 2, 1])
    def test_missing_and_invalid_tolerances(self):
        for seq in ([1, float('nan'), 3], [1, None, 3], [1, float('inf'), 3], [1, True, 3], '123'):
            with self.assertRaises(ValueError): match([1, 2, 3], seq, atol=.1)
        for tolerance in (-1, float('inf'), float('nan'), True):
            with self.assertRaises(ValueError): match([1, 2, 3], [1, 2, 3], atol=tolerance)
    def test_no_interpolation_or_nearest_individual_reordering(self):
        with self.assertRaisesRegex(ValueError, 'No numeric'):
            match([1, 10, 2, 20, 3], [1, 2, 3], atol=0)
    def test_relative_tolerance_and_inputs_unchanged(self):
        ref, candidate = [90, 100, 300, 500], [100.1, 299.9, 500.1]
        before = (list(ref), list(candidate))
        self.assertEqual(match(ref, candidate, atol=0, rtol=.002)['reference_indices'], [1, 2, 3])
        self.assertEqual((ref, candidate), before)
    def test_bounded_work(self):
        with self.assertRaisesRegex(ValueError, 'budget'):
            match(list(range(10000)), list(range(1000)), atol=0)

if __name__ == '__main__': unittest.main()
