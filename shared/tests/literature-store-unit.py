"""Synthetic deterministic transaction/recovery boundary tests; no private sources."""
import importlib.util
import json
import os
import struct
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))
import literature_store as store_module
from literature_store import Store
from literature_pdf import chunks, search_tokens, query_tokens
spec=importlib.util.spec_from_file_location('fixtures',Path(__file__).with_name('literature-fixtures.py'))
fixtures=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixtures)
BASE = ROOT / 'build' / ('v' + json.loads((ROOT/'package.json').read_text())['version']) / ('literature-python-' + str(__import__('time').time_ns()))
BASE.mkdir(parents=True)

class LiteratureTransactions(unittest.TestCase):
    def setUp(self):
        self.folder=BASE/self._testMethodName;self.folder.mkdir()
        self.store=Store(self.folder/'library')
        self.pid=self.store.projectCreate({'name':'Synthetic transaction'})['project']['id']
        self.a=self.folder/'a.pdf';self.b=self.folder/'b.pdf'
        fixtures.make_pdf(self.a,['FIRST synthetic preserved evidence'])
        fixtures.make_pdf(self.b,['SECOND synthetic evidence'])

    def job(self):
        return self.store.jobCreate({'projectId':self.pid,'paths':[str(self.a),str(self.b)]})

    def test_v4_vectors_survive_upgrade_encoder_switch_and_interrupted_batch(self):
        self.store.jobRun({'jobId':self.job()['jobId']})
        database = self.store.db
        chunk_ids = [row[0] for row in database.execute('SELECT id FROM chunks ORDER BY id')]
        vector = struct.pack('<f', 1.)
        legacy = [(key, 'old-model', 'test/1', vector) for key in chunk_ids]
        with database:
            database.execute('DROP TABLE chunk_vectors')
            database.execute('CREATE TABLE chunk_vectors(chunk_id TEXT PRIMARY KEY REFERENCES chunks(id),encoder TEXT NOT NULL,space TEXT,vector BLOB)')
            database.executemany('INSERT INTO chunk_vectors VALUES(?,?,?,?)', legacy)
            database.execute("INSERT OR REPLACE INTO sentence_model VALUES(1,'old-model')")
            database.execute('PRAGMA user_version=4')
        self.store.db.close()
        self.store = Store(self.folder/'library')
        self.addCleanup(self.store.db.close)
        self.assertEqual([tuple(row) for row in self.store.db.execute('SELECT * FROM chunk_vectors ORDER BY chunk_id')], legacy)
        def encode(model):
            return lambda texts, role='passage': (model, [('test/1', vector)] * len(texts))
        with patch('literature_semantic.encode', side_effect=[('new-model', []), None]):
            self.assertEqual(self.store.indexSentences({}), {'status':'model_unavailable','indexed':0})
        search = {'projectId':self.pid,'query':'异种语言问题','retrieval':'hybrid'}
        with patch('literature_semantic.configured',return_value=True), patch('literature_semantic.encode',encode('old-model')):
            self.assertTrue(self.store.search(search)['semanticSearch'])
        with patch('literature_semantic.encode',encode('new-model')):
            self.assertEqual(self.store.indexSentences({})['indexed'],len(legacy))
        with patch('literature_semantic.encode',encode('old-model')):
            self.assertEqual(self.store.indexSentences({})['indexed'],0)
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM chunk_vectors').fetchone()[0],2*len(legacy))
        with patch.dict(os.environ,{'NEXO_MULTILINGUAL_MODEL':'/synthetic/unavailable'}), patch('literature_semantic.encode',return_value=None):
            with patch('literature_semantic.time.time',return_value=100):
                self.assertEqual(self.store.indexSentences({})['status'],'model_unavailable')
            with patch('literature_semantic.time.time',return_value=101):
                self.assertEqual(self.store.search(search)['semanticStatus'],'model_unavailable')
            with patch('literature_semantic.time.time',return_value=161):
                self.assertEqual(self.store.search(search)['semanticStatus'],'index_pending')
        with patch('literature_semantic.configured',return_value=True), patch('literature_semantic.encode',encode('old-model')):
            self.assertTrue(self.store.search(search)['semanticSearch'])

    @unittest.skipUnless(os.environ.get('NEXO_EMBEDDING_HOST'), 'requires the native local encoder')
    def test_sentence_only_hit_is_scoped_and_survives_unavailable_encoder(self):
        fixtures.make_pdf(self.a,['The doctor prescribed pills.','The farmer harvested ripe apples.'],page_markers=False)
        fixtures.make_pdf(self.b,['Cobalt oxide diffraction patterns were recorded.'],page_markers=False)
        self.store.jobRun({'jobId':self.job()['jobId']})
        other=self.store.projectCreate({'name':'Different research group'})['project']['id']
        foreign=self.folder/'foreign.pdf'
        fixtures.make_pdf(foreign,['Physician recommended medication.'])
        job=self.store.jobCreate({'projectId':other,'paths':[str(foreign)]})
        self.store.jobRun({'jobId':job['jobId']})
        args={'projectId':self.pid,'query':'Physician recommended medication','retrieval':'hybrid'}
        self.assertEqual(self.store.search(args)['semanticStatus'],'index_pending')
        self.assertEqual(self.store.indexSentences({})['status'],'complete')
        result=self.store.search(args)
        self.assertTrue(result['semanticSearch'])
        self.assertEqual([hit['excerpt'] for hit in result['items']],['The doctor prescribed pills.'])
        document=result['items'][0]['documentId']
        next_doc=self.store.db.execute('SELECT id FROM documents WHERE project_id=? AND id<>?',(self.pid,document)).fetchone()[0]
        self.assertEqual(self.store.search({**args,'documentId':next_doc})['items'],[])
        with patch.dict(os.environ,{'NEXO_EMBEDDING_HOST':'/usr/bin/false'}):
            fallback=self.store.search(args)
            self.assertEqual((fallback['semanticStatus'],fallback['items']),('model_unavailable',[]))
            self.assertTrue(self.store.search({**args,'query':'Cobalt oxide'})['items'])
            self.assertEqual(self.store.indexSentences({})['status'],'model_unavailable')
            with patch('literature_semantic.encode',side_effect=AssertionError('unavailable encoder was relaunched')):
                self.assertEqual(self.store.search(args)['semanticStatus'],'model_unavailable')
        self.assertEqual(self.store.indexSentences({})['indexed'],0)

    def test_cancel_after_first_success_resume_keeps_revision(self):
        j=self.job();original=store_module.extract_pages
        def cancelling(path,cancelled):
            if str(path).endswith('.pdf') and self.store.db.execute('SELECT count(*) FROM documents').fetchone()[0]:
                self.store.jobCancel({'jobId':j['id']})
                raise InterruptedError('synthetic cancellation')
            yield from original(path,cancelled)
        with patch.object(store_module,'extract_pages',cancelling):
            result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['status'],'cancelled');self.assertEqual(result['completed'],1)
        did=result['items'][0]['documentId'];self.assertEqual(self.store.documents({'projectId':self.pid})['total'],1)
        self.store.jobResume({'jobId':j['id']});result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['status'],'completed');self.assertEqual(result['completed'],2);self.assertEqual(result['items'][0]['documentId'],did)

    def test_mid_page_failure_never_publishes_half_index(self):
        j=self.store.jobCreate({'projectId':self.pid,'paths':[str(self.a)]})
        def broken(*args):
            yield {'kind':'metadata','pageCount':2,'title':'Synthetic partial transaction'}
            yield {'kind':'page','page':1,'pageLabel':'i','text':'SHOULDNOTCOMMIT','status':'indexed'}
            raise ValueError('Synthetic extraction stopped before commit')
        with patch.object(store_module,'extract_pages',broken):
            result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['status'],'completed_with_errors');self.assertEqual(result['failed'],1)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chunks').fetchone()[0],0)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM documents').fetchone()[0],0)
        self.store.jobResume({'jobId':j['id']});self.assertEqual(self.store.jobRun({'jobId':j['id']})['completed'],1)

    def test_unexpected_interrupt_is_recoverable_not_completed(self):
        j=self.job()
        with patch.object(store_module,'extract_pages',side_effect=InterruptedError('Synthetic interrupt')):
            result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['status'],'interrupted');self.assertTrue(result['canResume']);self.assertEqual(result['completed'],0)
        self.store.jobResume({'jobId':j['id']});self.assertEqual(self.store.jobRun({'jobId':j['id']})['completed'],2)

    def test_store_selection_remains_available_after_interruption_then_releases_copy(self):
        staged = self.store.root / 'staged-inputs' / '80F58295-B6F4-4BE6-B8CF-E647C23E611E' / self.a.name
        staged.parent.mkdir(parents=True)
        original = self.a.read_bytes()
        staged.write_bytes(original)
        with self.assertRaisesRegex(ValueError, '导入副本已失效'):
            self.store.jobCreate({'projectId':self.pid,'candidates':[{'path':str(self.a),'stagedSelected':True}]})
        job = self.store.jobCreate({'projectId':self.pid,'candidates':[{
            'path':str(staged),'sourceKey':str(self.a),'sourceLabel':self.a.name,'stagedSelected':True}]})
        self.store.jobCancel({'jobId':job['id']})
        resumed = Store(self.store.root)
        resumed.recover({})
        self.assertTrue(staged.is_file())
        resumed.jobResume({'jobId':job['id']})
        imported = resumed.jobRun({'jobId':job['id']})
        self.assertEqual(imported['completed'],1)
        self.assertEqual(imported['items'][0]['sourceKey'],str(self.a))
        self.assertFalse(staged.parent.exists())
        self.assertEqual(self.a.read_bytes(),original)
        doc=imported['items'][0]['documentId']
        page=resumed.source({'projectId':self.pid,'documentId':doc,'page':1})
        self.assertIn('FIRST synthetic preserved evidence',page['pageText'])

    def test_crash_record_recovery_does_not_repeat_committed_item(self):
        j=self.job();first=self.store.db.execute('SELECT * FROM job_items WHERE job_id=? ORDER BY ordinal',(j['id'],)).fetchone();did,status=self.store.store_candidate(self.pid,json.loads(first['candidate_json']),j['id'])
        with self.store.db:
            self.store.db.execute("UPDATE jobs SET status='running',phase='indexing' WHERE id=?",(j['id'],))
            self.store.db.execute('UPDATE job_items SET status=?,document_id=? WHERE job_id=? AND ordinal=0',(status,did,j['id']))
            self.store.db.execute("UPDATE job_items SET status='running' WHERE job_id=? AND ordinal=1",(j['id'],))
        self.store.db.close();self.store=Store(self.folder/'library');self.store.recover({})
        result=self.store.job({'jobId':j['id']});self.assertEqual(result['status'],'interrupted');self.assertEqual(result['completed'],1)
        self.store.jobResume({'jobId':j['id']});result=self.store.jobRun({'jobId':j['id']});self.assertEqual(result['completed'],2);self.assertEqual(result['items'][0]['documentId'],did)

    def test_partial_pages_have_explicit_status_and_valid_page_citation(self):
        j=self.store.jobCreate({'projectId':self.pid,'paths':[str(self.a)]})
        def partial(*args):
            yield {'kind':'metadata','pageCount':2,'title':'Synthetic partial PDF'}
            yield {'kind':'page','page':1,'pageLabel':'iv','text':'RETRIEVABLE evidence','status':'indexed'}
            yield {'kind':'page','page':2,'pageLabel':'v','text':'','status':'failed','error':'synthetic page damage'}
        with patch.object(store_module,'extract_pages',partial):result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['items'][0]['status'],'partial');self.assertTrue(result['warnings'])
        hit=self.store.search({'projectId':self.pid,'query':'RETRIEVABLE'})['items'][0];self.assertEqual(hit['page'],1);self.assertEqual(hit['pageLabel'],'iv')
        source=self.store.source({'projectId':self.pid,'documentId':hit['documentId'],'page':2});self.assertEqual(source['pageText'],'');self.assertEqual(source['document']['status'],'partial')

    def test_readers_do_not_wait_for_uncommitted_writer(self):
        import time
        self.store.db.execute('BEGIN IMMEDIATE')
        self.store.db.execute('UPDATE projects SET name=? WHERE id=?',('Uncommitted synthetic',self.pid))
        start=time.monotonic();reader=Store(self.folder/'library')
        self.assertEqual(reader.project(self.pid)['name'],'Synthetic transaction')
        self.assertLess(time.monotonic()-start,1)
        reader.db.close();self.store.db.rollback()

    def test_source_changed_during_copy_never_publishes_revision(self):
        j=self.store.jobCreate({'projectId':self.pid,'paths':[str(self.a)]})
        original=self.store.cancelled;calls=0
        def changed(jid):
            nonlocal calls
            calls+=1
            if calls==2:
                with self.a.open('ab') as f:f.write(b'\n% Synthetic concurrent source write')
            return original(jid)
        with patch.object(self.store,'cancelled',changed):result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['failed'],1);self.assertIn('源文件发生变化',result['items'][0]['error'])
        self.assertEqual(self.store.documents({'projectId':self.pid})['total'],0)

    def test_mixed_text_and_scanned_pages_is_partial(self):
        j=self.store.jobCreate({'projectId':self.pid,'paths':[str(self.a)]})
        def mixed(*args):
            yield {'kind':'metadata','pageCount':2,'title':'Synthetic mixed PDF'}
            yield {'kind':'page','page':1,'pageLabel':'1','text':'READABLE text','status':'indexed'}
            yield {'kind':'page','page':2,'pageLabel':'2','text':'','status':'needs_ocr'}
        with patch.object(store_module,'extract_pages',mixed):result=self.store.jobRun({'jobId':j['id']})
        self.assertEqual(result['items'][0]['status'],'partial');self.assertIn('OCR',result['warnings'][0])

    def test_chinese_tokens_and_page_chunk_offsets(self):
        self.assertIn('电池',search_tokens('电池循环 Battery'));self.assertEqual(query_tokens('电池循环'),['电池','池循','循环'])
        text='abc battery 电池循环\n'*400;parts=list(chunks(text));self.assertGreater(len(parts),2)
        for _,a,b,part in parts:self.assertEqual(text[a:b],part)
        self.assertTrue(all(x[2]>x[1] for x in parts))

    def tearDown(self):
        self.store.db.close()

    def test_large_project_fuzzy_search_preserves_tail_evidence_and_scope(self):
        total=3060
        def pages(*args):
            yield {'kind':'metadata','pageCount':total,'title':'Synthetic scale fixture'}
            for number in range(1,total+1):
                text='Electrochemical exfoliation.' if number==total else 'Sintered powder baseline.'
                yield {'kind':'page','page':number,'pageLabel':str(number),'text':text,'status':'indexed'}
        job=self.store.jobCreate({'projectId':self.pid,'paths':[str(self.a)]})
        with patch.object(store_module,'extract_pages',pages):
            imported=self.store.jobRun({'jobId':job['id']})
        self.assertEqual(imported['completed'],1,imported)
        args={'projectId':self.pid,'query':'exfolliation','retrieval':'hybrid','limit':3,'distinctPages':True}
        result=self.store.search(args)
        self.assertEqual([hit['page'] for hit in result['items']],[total])
        self.assertEqual(result['sparseStatus'],'searched')
        other=self.store.projectCreate({'name':'Isolated scale control'})['project']['id']
        self.assertEqual(self.store.search({**args,'projectId':other})['items'],[])

if __name__=='__main__':unittest.main(verbosity=2)
