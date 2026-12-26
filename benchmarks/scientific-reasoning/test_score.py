"""Synthetic scoring checks. No model calls, credentials or external data."""
import json
import unittest

from score import parse, score


class ScoreTests(unittest.TestCase):
    case = parse('{"expected":{"x":1,"y":2.25},"tolerance":{"x":0,"y":0.01},'
                 '"sha256":"data","questionSha256":"prompt"}')
    valid = '{"x":1,"y":2.26,"diagnosis":"对照验证"}'

    def line(self, **changes):
        row = dict(id='t', agent='a', status='completed', answer=self.valid,
                   sha256='data', questionSha256='prompt')
        return json.dumps({**row, **changes})

    def result(self, **changes):
        return score({'t': self.case}, [self.line(**changes)])['agents']['a']

    def test_labels_and_denominators(self):
        report = score({'t': self.case, 'u': self.case},
                       [self.line(), self.line(agent='b', elapsed=8)], ['b','a','absent'])['agents']
        self.assertEqual(report['a'], report['b'])
        for item in report.values():
            self.assertEqual((item['tasks_total'],item['numbers_total']), (2,4))
        self.assertEqual(report['a']['tasks_correct'], 1)
        self.assertEqual(report['absent']['numbers_correct'], 0)
        self.assertEqual(self.result(status='timeout')['numbers_correct'], 0)

    def test_strict_structure(self):
        for answer in ('{}', self.valid.replace('对照验证',' '), self.valid[:-1]+',"extra":2}',
                       self.valid[:-1]+',"x":1}', self.valid.replace('2.26','NaN'),
                       self.valid.replace('2.26','Infinity'), self.valid+' trailing', {}):
            self.assertEqual(self.result(answer=answer)['numbers_correct'], 0)

    def test_numeric_fields(self):
        self.assertEqual(self.result()['tasks_correct'], 1)
        for value in ('true','"1"','null','[]','1.000000000000000000000000000001','1e9999'):
            r = self.result(answer=self.valid.replace(':1,', ':'+value+','))
            self.assertEqual((r['tasks_correct'],r['numbers_correct']), (0,1))
        r = self.result(answer=self.valid.replace('2.26','2.260000000000001'))
        self.assertEqual(r['numbers_correct'], 1)

    def test_duplicates_and_hashes(self):
        for field in ('sha256','questionSha256'):
            self.assertEqual(self.result(**{field:'other'})['numbers_correct'], 0)
        with self.assertRaises(ValueError):
            score({'t': self.case}, [self.line(status='failed'), self.line()])
        with self.assertRaises(ValueError):
            score({'t': self.case}, [self.line()[:-1]+',"agent":"b"}'])


if __name__ == '__main__':
    unittest.main()
