"""Isolated attachment tests; originals and Zotero are never changed."""
import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'backend'))
from literature_store import Store
from literature_attachment import verify_attachment, text_key

spec = importlib.util.spec_from_file_location('fixtures', Path(__file__).with_name('literature-fixtures.py'))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)

TITLE = 'An original study of corrosion resistance'
DOI = '10.1000/test'
TEXT = f'{TITLE}\nAda Example\n2025\nhttps://doi.org/{DOI}'
BODY = 'Electrochemical corrosion measurements and results. ' * 8


class Attachments(unittest.TestCase):
    def test_encoded_scientific_title_keeps_strict_pdf_identity(self):
        title='Microstructure of SiO&lt;sub&gt;2&lt;/sub&gt; coatings'
        citation={'title':title,'doi':DOI,'authors':['Ada Example']}
        self.assertEqual(text_key(title),text_key('Microstructure of SiO₂ coatings'))
        self.assertEqual(verify_attachment(citation,{'title':'Microstructure of SiO2 coatings','doi':DOI},'Microstructure of SiO2 coatings\nAda Example\nDOI: '+DOI),['doi','title'])
        with self.assertRaises(ValueError):
            verify_attachment(citation,{'title':'Unrelated coating','doi':DOI},'Unrelated coating\nAda Example\nDOI: '+DOI)

    def test_pmc_manuscript_uses_its_own_final_publication_doi(self):
        citation = {'title':TITLE, 'doi':DOI}
        front = TITLE + '\nAbstract\n' + BODY * 8 + '\n'
        banner = 'Example. Author manuscript; available in PMC 2025 November 19.\nPublished in final edited form as:\n'
        publication = f'Example. 2025; 8(1): doi:{DOI}.\n'
        self.assertGreater(len(front), 2500)
        self.assertEqual(verify_attachment(citation, {'title':TITLE}, front + banner + publication), ['doi', 'title'])
        with self.assertRaises(ValueError):
            verify_attachment(citation, {'title':TITLE}, front + 'References\n' + publication)
        with self.assertRaisesRegex(ValueError, 'DOI.+不一致'):
            verify_attachment(citation, {'title':TITLE}, front + banner + publication.replace(DOI, '10.1000/other'))
        with self.assertRaises(ValueError):
            verify_attachment(citation, {'title':'Another manuscript'}, front.replace(TITLE, 'Another manuscript') + banner + publication)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=ROOT/'build')
        self.root = Path(self.tmp.name)
        self.store = Store(self.root/'library')
        self.pid = self.store.projectCreate({'name':'Isolated'})['project']['id']
        self.pdf = self.root/'test.pdf'
        fixtures.make_pdf(self.pdf, [TEXT + '\nIntroduction\n' + BODY, 'Results\n' + BODY], TITLE)
        self.sha = hashlib.sha256(self.pdf.read_bytes()).hexdigest()
        self.record = {'sourceKey':'crossref:'+DOI,'sourceType':'crossref',
            'metadata':{'title':TITLE,'authors':['Ada Example'],'year':'2025','doi':DOI}}
        self.did = self.run_candidate(self.record)['items'][0]['documentId']

    def tearDown(self):
        self.store.db.close()
        self.tmp.cleanup()

    def candidate(self, file):
        return self.store.attachmentCandidate({'projectId':self.pid,'documentId':self.did,'path':str(file)})['candidate']

    def run_candidate(self, candidate):
        job = self.store.jobCreate({'projectId':self.pid,'candidates':[candidate]})
        return self.store.jobRun({'jobId':job['jobId']})

    def document(self):
        result = self.store.documents({'projectId':self.pid})
        self.assertEqual(result['total'],1)
        return result['items'][0]

    def test_preserves_identity_original_and_bibliographic_refresh(self):
        job = self.run_candidate(self.candidate(self.pdf))
        self.assertEqual(job['items'][0]['status'],'indexed',job)
        doc = self.document()
        self.assertEqual((doc['id'],doc['title'],doc['doi']),(self.did,TITLE,DOI))
        self.assertEqual(doc['pdfAttachment']['identity'],['doi','title','year'])
        self.assertEqual(doc['sha256'],self.sha)
        self.assertEqual(hashlib.sha256(self.pdf.read_bytes()).hexdigest(),self.sha)
        for record in (self.record,{**self.record,'sourceKey':'europepmc:'+DOI}):
            item = self.run_candidate(record)['items'][0]
            self.assertEqual(item['documentId'],self.did)
            self.assertEqual(item['attachmentStatus'],'indexed')
            self.assertEqual(item['pageCount'],2)
        self.assertEqual(self.document()['status'],'indexed')

    def test_same_pdf_reuses_existing_attachment(self):
        self.run_candidate(self.candidate(self.pdf))
        repeated = self.run_candidate(self.candidate(self.pdf))
        self.assertEqual(repeated['items'][0]['status'],'reused',repeated)
        self.assertEqual(self.document()['id'],self.did)

    def test_manual_pdf_marker_survives_rediscovery_and_clears_after_attachment(self):
        args = {'projectId':self.pid,'documentId':self.did,'reason':'No verified open PDF'}
        self.assertTrue(self.store.markManualPDF(args)['marked'])
        expected = self.document()['manualPDF']
        self.store.db.close()
        self.store = Store(self.root/'library')
        refreshed = {**self.record,'sourceKey':'europepmc:'+DOI,'sourceType':'europepmc',
                     'metadata':{**self.record['metadata'],'discovery':{'retrievedAt':'later'}}}
        self.assertEqual(self.run_candidate(refreshed)['items'][0]['documentId'],self.did)
        self.assertEqual(self.document()['manualPDF'],expected)
        self.run_candidate(self.candidate(self.root/'missing.pdf'))
        self.assertEqual(self.document()['manualPDF'],expected)
        self.run_candidate(self.candidate(self.pdf))
        self.assertEqual(self.document()['id'],self.did)
        self.assertIsNone(self.document()['manualPDF'])
        self.assertFalse(self.store.markManualPDF(args)['marked'])

    def test_wrong_corrupt_missing_and_abstract_only_preserve_record(self):
        wrong = self.root/'wrong.pdf'
        fixtures.make_pdf(wrong,[f'Other paper\nAda Example\nhttps://doi.org/{DOI}\nIntroduction\n'+BODY,'Results\n'+BODY])
        corrupt = self.root/'corrupt.pdf'
        corrupt.write_bytes(b'%PDF-1.7\ninvalid')
        abstract = self.root/'abstract.pdf'
        fixtures.make_pdf(abstract,[TEXT+'\nAbstract\nA short abstract.'],TITLE)
        for file in (wrong, corrupt, self.root/'missing.pdf', abstract):
            failed = self.run_candidate(self.candidate(file))
            self.assertEqual(failed['failed'],1,failed)
            self.assertEqual(self.document()['status'],'metadata_only')
        managed = self.root/'library'/'projects'/self.pid/'files'
        self.assertEqual(list(managed.iterdir()),[])

    def test_cancelled_job_can_resume_without_a_duplicate(self):
        job = self.store.jobCreate({'projectId':self.pid,'candidates':[self.candidate(self.pdf)]})
        args = {'jobId':job['jobId']}
        self.assertEqual(self.store.jobCancel(args)['status'],'cancelled')
        self.assertEqual(self.document()['status'],'metadata_only')
        self.store.jobResume(args)
        self.assertEqual(self.store.jobRun(args)['items'][0]['documentId'],self.did)
        self.assertEqual(self.document()['status'],'indexed')

    def test_download_survives_cancel_and_reopen_then_releases_staging(self):
        staging = self.root/'library'/'downloads'/'pmc-test'
        staging.mkdir(parents=True)
        download = staging/(self.sha+'.pdf')
        download.write_bytes(self.pdf.read_bytes())
        candidate = self.candidate(download)
        candidate['acquisition'] = {'doi':DOI,'sha256':self.sha,'license':'CC BY','provider':'NLM PubMed Central'}
        job = self.store.jobCreate({'projectId':self.pid,'candidates':[candidate]})
        args = {'jobId':job['jobId']}
        self.store.jobCancel(args)
        self.store.db.close()
        self.store = Store(self.root/'library')
        self.store.recover({})
        self.assertTrue(download.exists())
        self.assertEqual(self.document()['status'],'metadata_only')
        self.store.jobResume(args)
        self.assertEqual(self.store.jobRun(args)['items'][0]['documentId'],self.did)
        self.assertEqual(self.document()['pdfAttachment']['acquisition']['license'],'CC BY')
        self.assertFalse(staging.exists())

    def test_wrong_project_rejected(self):
        project = self.store.projectCreate({'name':'Other'})['project']['id']
        with self.assertRaises(ValueError):
            self.store.attachmentCandidate({'projectId':project,'documentId':self.did,'path':str(self.pdf)})


if __name__ == '__main__':
    unittest.main()
