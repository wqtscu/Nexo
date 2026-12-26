"""RAG invariants for mutable attachments and immutable citations."""
import importlib.util
import json
import sys
import unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('attachments',Path(__file__).with_name('literature-attachment-unit.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
class Updates(base.Attachments):
    def test_replace_reindexes_and_old_citation_keeps_original_pdf(self):
        self.run_candidate(self.candidate(self.pdf));old=self.store.source({'projectId':self.pid,'documentId':self.did})
        replacement=self.root/'updated.pdf'
        base.fixtures.make_pdf(replacement,[base.TEXT+'\nIntroduction\n'+base.BODY,'Results\nNEWATTACHMENTTOKEN '+base.BODY],base.TITLE)
        candidate=self.store.attachmentCandidate({'projectId':self.pid,'documentId':self.did,'path':str(replacement),'replace':True})['candidate']
        result=self.run_candidate(candidate);self.assertEqual(result['items'][0]['status'],'indexed',result)
        fresh=self.store.source({'projectId':self.pid,'documentId':self.did,'page':2});self.assertIn('NEWATTACHMENTTOKEN',fresh['pageText']);self.assertNotEqual(fresh['document']['sha256'],old['document']['sha256'])
        pinned=self.store.source({'projectId':self.pid,'documentId':self.did,'indexRevision':old['indexRevision'],'expectedSha256':old['document']['sha256']})
        self.assertEqual(pinned['path'],old['path']);self.assertNotEqual(pinned['path'],fresh['path'])
        self.assertTrue(self.store.search({'projectId':self.pid,'query':'NEWATTACHMENTTOKEN'})['items'])
        hits=self.store.search({'projectId':self.pid,'documentId':self.did,'indexRevision':old['indexRevision'],
                                'readerEvidence':True,'query':'Introduction','retrieval':'hybrid'})['items']
        self.assertTrue(hits)
        self.assertEqual({hit['sha256'] for hit in hits},{old['document']['sha256']})
    def test_old_institution_pdf_remains_resolvable_after_replacement(self):
        args={'projectId':self.pid,'documentId':self.did}
        self.run_candidate(self.candidate(self.pdf))
        old=self.store.source(args)
        saved={'kind':'institution_browser','provider':'University','doi':base.DOI,'sha256':self.sha}
        with self.store.db:
            for table, row_id in [('documents',self.did),('index_revisions',old['indexRevision'])]:
                self.store.db.execute(
                    f"""UPDATE {table} SET metadata_json=json_set(metadata_json,
                        '$.pdfAttachment.acquisition',json(?),'$.cloudAllowed',json('false')) WHERE id=?""",
                    (json.dumps(saved),row_id))
        replacement=self.root/'open-version.pdf'
        base.fixtures.make_pdf(replacement,[base.TEXT+'\nIntroduction\n'+base.BODY+' New public version.'],base.TITLE)
        self.run_candidate(self.store.attachmentCandidate({**args,'path':str(replacement),'replace':True})['candidate'])
        pinned=self.store.source({**args,'indexRevision':old['indexRevision'],'expectedSha256':old['document']['sha256'],'forCloud':True})
        self.assertEqual(pinned['pageText'],old['pageText'])
        self.assertEqual(pinned['path'],old['path'])
        metadata=self.store.db.execute('SELECT metadata_json FROM index_revisions WHERE id=?',(old['indexRevision'],)).fetchone()
        self.assertEqual(json.loads(metadata['metadata_json'])['pdfAttachment']['acquisition'],saved)
        self.assertNotEqual(self.store.source(args)['path'],pinned['path'])

    def test_retired_download_candidate_leaves_record_available_for_manual_attachment(self):
        candidate=self.candidate(self.pdf)
        acquisition={'kind':'institution_browser','provider':'University','doi':base.DOI,'sha256':self.sha}
        args={'projectId':self.pid,'documentId':self.did,'path':str(self.pdf)}
        with self.assertRaisesRegex(ValueError,'补挂 PDF'):
            self.store.attachmentCandidate({**args,'acquisition':acquisition})
        result=self.run_candidate({**candidate,'sourceType':'institution_subscription','acquisition':acquisition})
        item=result['items'][0]
        self.assertEqual(item['status'],'failed')
        self.assertIn('补挂 PDF',item['error'])
        self.assertEqual(self.document()['id'],self.did)
        self.assertTrue(self.pdf.is_file())
        result=self.run_candidate(candidate)
        self.assertEqual(result['items'][0]['status'],'indexed',result)
        self.assertEqual(self.document()['sha256'],self.sha)

    def test_si_search_and_replace_hide_old_text_and_keep_parent(self):
        si=self.root/'SI.pdf';base.fixtures.make_pdf(si,['Supporting information\nSIMETHODALPHA '+base.BODY], 'Supporting information')
        args={'projectId':self.pid,'documentId':self.did,'path':str(si),'role':'si'}
        result=self.run_candidate(self.store.attachmentCandidate(args)['candidate']);self.assertEqual(result['items'][0]['status'],'indexed',result)
        sid=result['items'][0]['documentId'];self.assertNotEqual(sid,self.did)
        self.assertEqual(self.store.documents({'projectId':self.pid})['total'],1)
        parent=self.store.source({'projectId':self.pid,'documentId':self.did})
        self.assertEqual(parent['document']['attachments'][0]['id'],sid)
        hits=self.store.search({'projectId':self.pid,'query':'SIMETHODALPHA'})['items'];self.assertTrue(hits);self.assertEqual(hits[0]['documentId'],sid)
        newer=self.root/'SI-new.pdf';base.fixtures.make_pdf(newer,['Supporting information\nSIMETHODBETA '+base.BODY], 'Supporting information')
        result=self.run_candidate(self.store.attachmentCandidate({**args,'path':str(newer),'replaceAttachmentId':sid})['candidate']);self.assertEqual(result['items'][0]['documentId'],sid,result)
        self.assertTrue(self.store.search({'projectId':self.pid,'query':'SIMETHODBETA'})['items']);self.assertFalse(self.store.search({'projectId':self.pid,'query':'SIMETHODALPHA'})['items'])
    def test_metadata_nested_folders_and_scope(self):
        self.store.updateMetadata({'projectId':self.pid,'documentId':self.did,'metadata':{'journal':'Test Journal','affiliations':['Test Institute'],'folders':['电化学/阻抗','腐蚀']}})
        self.assertEqual(self.store.folders({'projectId':self.pid})['folders'],['电化学','电化学/阻抗','腐蚀'])
        self.assertEqual(self.store.documents({'projectId':self.pid,'folder':'电化学'})['total'],1)
        self.assertEqual(self.store.documents({'projectId':self.pid})['items'][0]['journal'],'Test Journal')
        other=self.store.projectCreate({'name':'Other'})['project']['id']
        with self.assertRaises(ValueError):self.store.updateMetadata({'projectId':other,'documentId':self.did,'metadata':{'title':'Wrong'}})
if __name__=='__main__':unittest.main()
