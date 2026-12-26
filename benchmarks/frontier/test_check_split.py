import hashlib
import unittest

from check_split import verify


def case(label):
    question = "验证 " + label
    return dict(sourceId=label, sourceName="Study " + label, url="https://example.org/" + label,
                question=question, questionSha256=hashlib.sha256(question.encode()).hexdigest(),
                sha256=hashlib.sha256(label.encode()).hexdigest())


class SplitTests(unittest.TestCase):
    def test_repeated_sources_within_batch_but_new_questions(self):
        first, second = case("a"), case("b")
        for field in ("sourceId", "sourceName", "url"):
            second[field] = first[field]
        self.assertEqual(verify([first, second], [[case("c")]]),
                         dict(tasks=2, sources=1, prior_tasks=1, overlaps=0))

    def test_no_renaming_or_cosmetic_prompt_changes_across_batches(self):
        old = case("a")
        for field in ("sourceId", "sourceName", "url", "sha256"):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "overlap"):
                verify([dict(case("b"), **{field: old[field]})], [[old]])
        with self.assertRaisesRegex(ValueError, "question"):
            verify([case(" Ａ")], [[old]])

    def test_legacy_manifest_and_uci_mirror(self):
        old = case("a")
        del old["sourceName"], old["sourceId"]
        old["url"] = "https://archive.ics.uci.edu/static/public/123/original.zip"
        with self.assertRaisesRegex(ValueError, "sourceURL"):
            verify([dict(case("b"), url="https://archive.ics.uci.edu/dataset/123/title")], [[old]])

    def test_one_source_cannot_be_counted_twice(self):
        with self.assertRaisesRegex(ValueError, "multiple identifiers"):
            verify([case("a"), dict(case("b"), url=case("a")["url"])], [[case("c")]])

    def test_incomplete_records_and_intra_batch_collisions(self):
        with self.assertRaisesRegex(ValueError, "digest"):
            verify([case("a")], [[dict(case("b"), question="edited")]])
        with self.assertRaisesRegex(ValueError, "empty"):
            verify([case("a")], [[case("b")], []])
        with self.assertRaisesRegex(ValueError, "table"):
            verify([case("a"), case("a")], [[case("c")]])


if __name__ == "__main__":
    unittest.main()
