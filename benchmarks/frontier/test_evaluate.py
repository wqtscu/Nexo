import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

from evaluate import GROUPS, dump, mask, responses, seal, summarize, unseal


class Evaluation(unittest.TestCase):
    def setUp(self):
        self.case = dict(group="industry", sourceId="forge", question="q", rubric=list("1234"),
                         sha256="a"*64, questionSha256="b"*64,
                         expected=dict(count=Decimal(4)), tolerance=dict(count=Decimal(0)))
        self.cases = {"i01": self.case}
        self.rows = [dict(agent=a, id="i01", status="completed", answer=dump(dict(count=n, diagnosis="test")),
                          sha256="a"*64, questionSha256="b"*64, receipt="hidden")
                     for a, n in [("left", 4), ("right", 5)]]
        self.agents, self.runs = responses(self.cases, map(dump, self.rows))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.review = Path(self.tmp.name, "masked")

    def test_two_reviewers_independent_orders_and_conservative_intersection(self):
        bits = iter([1, 0])
        packets, key = mask(self.cases, self.runs, self.agents, lambda: next(bits))
        self.assertEqual(set(packets), set(GROUPS)-{"industry"})
        self.assertNotIn("hidden", dump(packets))
        self.assertNotIn("left", dump(packets))
        self.assertEqual(packets["nature"][0]["A"]["values"], {"count": "5"})
        seal(packets, key, self.review)
        for name, a, b in [("nature", "1100", "1111"), ("systems", "1011", "1111")]:
            (self.review / f"{name}.marks.jsonl").write_text(dump(dict(id="i01", reviewId=packets[name][0]["reviewId"], A=a, B=b)))
        ratings = unseal(self.cases, self.runs, self.agents, self.review)
        report = summarize(self.cases, self.runs, self.agents, ratings)
        self.assertEqual(report["all"]["points"]["interval"], [1, 1])
        self.assertEqual(report["all"]["task_correct"]["wins"], 1)
        self.assertEqual(report["all"]["full"]["ties"], 1)
        self.assertEqual(report["all"]["agents"]["left"]["points"], 3)
        self.runs["i01", "left"]["answer"] = dump(dict(count=0, diagnosis="test"))
        with self.assertRaises(ValueError):
            unseal(self.cases, self.runs, self.agents, self.review)

    def test_changed_packet_and_stale_marks_are_rejected(self):
        self.runs["i01", "left"]["answer"] = dump(dict(count="leak", diagnosis="Nexo / Codex"))
        packets, key = mask(self.cases, self.runs, self.agents)
        for word in ("leak", "Nexo", "Codex"):
            self.assertNotIn(word, dump(packets))
        seal(packets, key, self.review)
        for name in packets:
            (self.review / f"{name}.marks.jsonl").write_text(dump(dict(
                id="i01", reviewId="stale", A="1111", B="1111")))
        with self.assertRaisesRegex(ValueError, "bad review key"):
            unseal(self.cases, self.runs, self.agents, self.review)
        (self.review / "nature.jsonl").write_text("replaced")
        with self.assertRaisesRegex(ValueError, "mismatched review packet"):
            unseal(self.cases, self.runs, self.agents, self.review)

    def test_no_dropped_answers_duplicates_or_hash_substitutions(self):
        for rows in (self.rows[:1], self.rows+self.rows, [self.rows[0], dict(self.rows[1], sha256="c"*64)]):
            with self.assertRaises(ValueError):
                responses(self.cases, map(dump, rows))

    def test_failures_stay_in_denominator(self):
        self.runs["i01", "left"]["status"] = "failed"
        self.runs["i01", "right"]["answer"] = '{"count":4,"count":4,"diagnosis":"text"}'
        packets, key = mask(self.cases, self.runs, self.agents)
        seal(packets, key, self.review)
        for name in packets:
            self.assertIsNone(packets[name][0]["A"])
            (self.review / f"{name}.marks.jsonl").write_text(dump(dict(id="i01", reviewId=packets[name][0]["reviewId"], A="1111", B="0000")))
        with self.assertRaises(ValueError):
            unseal(self.cases, self.runs, self.agents, self.review)
        for name in packets:
            (self.review / f"{name}.marks.jsonl").write_text(dump(dict(id="i01", reviewId=packets[name][0]["reviewId"], A="0000", B="0000")))
        ratings = unseal(self.cases, self.runs, self.agents, self.review)
        report = summarize(self.cases, self.runs, self.agents, ratings)
        for scores in report["all"]["agents"].values():
            self.assertEqual(scores["numbers_total"], 1)
            self.assertEqual(scores["numbers_correct"], 0)


if __name__ == "__main__":
    unittest.main()
