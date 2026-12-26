"""Long PDF Info bylines may be omitted from the shorter XMP author list."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from pypdf import PdfReader, PdfWriter

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))
from literature_pdf import extract_pages
from literature_attachment import verify_attachment

spec = importlib.util.spec_from_file_location('fixtures', Path(__file__).with_name('literature-fixtures.py'))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)


class LongByline(unittest.TestCase):
    def test_original_author_survives_without_loosening_title_or_doi(self):
        title = 'A synthetic test of language diversity across regions'
        citation = {'title': title, 'authors': ['Ada Example'], 'doi': '10.1000/example'}
        with tempfile.TemporaryDirectory(dir=ROOT/'build') as folder:
            raw = Path(folder)/'source.pdf'
            target = Path(folder)/'long-byline.pdf'
            fixtures.make_pdf(raw, [title + '\nAdaExample1,2†*,JohnSmith3\nAbstract\n' + 'Sample findings. '*14], title)
            writer = PdfWriter(clone_from=PdfReader(raw))
            writer.add_metadata({'/Author': 'Ada Example, ' + ', '.join('Synthetic Author' for _ in range(62))})
            with target.open('wb') as output:
                writer.write(output)
            pages = extract_pages(target)
            pdf = next(pages)
            front = next(pages)['rawText']
            self.assertEqual(verify_attachment(citation, pdf, front), ['title', 'author'])
            with self.assertRaisesRegex(ValueError, 'DOI.+不一致'):
                verify_attachment(citation, {**pdf, 'doi':'10.1000/unrelated'}, front)
            for wrong in ({'title':'Completely different paper'}, {'authors':['Philip Missing']}):
                with self.assertRaises(ValueError):
                    verify_attachment({**citation, **wrong}, pdf, front)


if __name__ == '__main__':
    unittest.main()
