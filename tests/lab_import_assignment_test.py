"""Synthetic import/assignment regression tests. No user workspace or network."""
import concurrent.futures
import copy
import csv
import hashlib
import json
import sqlite3
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
import lab_structured
from lab_store import run, Store


class ImportAssignmentTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='research-import-assignment-',dir='/tmp')
        self.root=Path(self.temp.name)
        self.project=self.call('record',kind='project',payload={'name':'Synthetic import project'})['id']
        self.first=self.record('First')
        self.second=self.record('Second')
        self.file=self.root/'explicit.csv'
        self.file.write_text('sample_id,value\nA,1\nB,\nC,0\n',encoding='utf-8')

    def tearDown(self):self.temp.cleanup()

    def call(self,method,**p):
        if hasattr(self,'project'):p.setdefault('project_id',self.project)
        return run({'root':str(self.root/'lab'),'method':method,'params':p})

    def record(self,name,**p):return self.call('record',kind='experiment',payload={'name':name,**p})

    def imported(self,**p):
        p.setdefault('path',str(self.file))
        return self.call('structured_import',**p)

    def stored_rows(self):
        with sqlite3.connect(self.root/'lab/lab.sqlite') as db:
            return {table:db.execute('SELECT * FROM '+table+' ORDER BY rowid').fetchall() for table in ('records','revisions','audit')}

    def test_all_chosen_links_commit_with_file_and_retry_is_additive(self):
        imported=self.imported(record_ids=[self.first['id'],self.second['id']])
        self.assertFalse(imported['reused'])
        self.assertEqual(imported['linked_record_ids'],[self.first['id'],self.second['id']])
        before=self.call('state')
        repeated=self.imported(record_ids=[self.second['id']])
        self.assertTrue(repeated['reused'])
        self.assertEqual(repeated['dataset']['id'],imported['dataset']['id'])
        self.assertEqual(before,self.call('state'))
        # Choosing no records means do not add links, not remove old links.
        self.imported(record_ids=[])
        self.assertEqual(before,self.call('state'))
        state=self.call('structured_state')['datasets'][0]
        self.assertEqual({r['id'] for r in state['linkedRecords']},{self.first['id'],self.second['id']})

    def test_validate_every_record_before_reading_or_archiving(self):
        other=self.call('record',project_id=None,kind='project',payload={'name':'Other'})['id']
        foreign=self.call('record',project_id=other,kind='experiment',payload={'name':'Foreign'})
        before=self.call('state')
        with patch.object(Store,'import_file') as import_file:
            for ids in ([self.first['id'],foreign['id']],['missing'],[self.project]):
                with self.assertRaises(ValueError):self.imported(record_ids=ids)
            import_file.assert_not_called()
        self.assertEqual(before,self.call('state'))
        self.assertFalse((self.root/'lab/blobs').exists())

    def test_invalid_assignments_and_folder_inputs_have_no_side_effects(self):
        before=self.call('state')
        for ids in (None,'all',{},[None],[''],[self.first['id']]*2,[str(i) for i in range(101)]):
            with self.assertRaises(ValueError):self.imported(record_ids=ids)
        symlink=self.root/'link.csv';symlink.symlink_to(self.file)
        for file in (str(self.root),'relative.csv',str(self.root/'absent.csv'),str(symlink),'bad\0path'):
            with self.assertRaises(ValueError):self.imported(path=file,record_ids=[])
        for options in ([],1,'first sheet'):
            with self.assertRaises(ValueError):self.imported(options=options,record_ids=[])
        self.assertEqual(before,self.call('state'))
        self.assertFalse((self.root/'lab/blobs').exists())

    def test_link_failure_rolls_back_only_current_file_and_preserves_raw(self):
        previous=self.root/'previous.csv';previous.write_text('x,y\n1,2\n')
        saved=self.imported(path=str(previous),record_ids=[self.first['id']])
        before=self.call('state');stored=self.stored_rows();raw=self.file.read_bytes();original_link=lab_structured.link
        def fail_on_second(store,project,p):
            result=original_link(store,project,p)
            if p['record_id']==self.second['id']:raise RuntimeError('Synthetic failure after second link')
            return result
        with patch.object(lab_structured,'link',side_effect=fail_on_second):
            with self.assertRaisesRegex(RuntimeError,'Synthetic failure'):
                self.imported(record_ids=[self.first['id'],self.second['id']])
        self.assertEqual(before,self.call('state'),'No partial dataset, asset, link, revision or audit commit')
        self.assertEqual(stored,self.stored_rows())
        self.assertEqual(self.file.read_bytes(),raw)
        archived=self.root/'lab/blobs'/(hashlib.sha256(raw).hexdigest()+'.csv')
        self.assertEqual(archived.read_bytes(),raw,'Never delete successful or staged raw archives on failure')
        self.assertEqual(self.call('structured_preview',dataset_id=saved['dataset']['id'])['rows'],1)
        retry=self.imported(record_ids=[self.first['id'],self.second['id']])
        self.assertFalse(retry['reused'])
        self.assertEqual(len(self.call('structured_state')['datasets']),2)

    def test_failed_additional_links_keep_prior_dataset_and_links_unchanged(self):
        saved=self.imported(record_ids=[self.first['id']]);before=self.call('state')
        original_link=lab_structured.link
        def fail_after_link(store,project,p):
            original_link(store,project,p)
            raise RuntimeError('Synthetic link failure')
        with patch.object(lab_structured,'link',side_effect=fail_after_link):
            with self.assertRaises(RuntimeError):self.imported(record_ids=[self.second['id']])
        self.assertEqual(before,self.call('state'))
        retry=self.imported(record_ids=[self.second['id']])
        self.assertTrue(retry['reused'])
        self.assertEqual(retry['dataset']['id'],saved['dataset']['id'])
        self.assertEqual(len(self.call('structured_state')['datasets'][0]['linkedRecords']),2)

    def test_concurrent_identical_imports_reuse_one_dataset_and_unique_links(self):
        ids=[self.first['id'],self.second['id'],self.first['id'],self.second['id']]
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results=list(pool.map(lambda id:self.imported(record_ids=[id]),ids))
        self.assertEqual(len({r['dataset']['id'] for r in results}),1)
        self.assertEqual(sum(not r['reused'] for r in results),1)
        state=self.call('state')['records']
        self.assertEqual(sum(r['kind']=='asset' for r in state),1)
        self.assertEqual(sum(r['kind']=='dataset' for r in state),1)
        self.assertEqual(sum(r['kind']=='record_file' for r in state),2)

    def test_concurrent_legacy_and_database_imports_share_deduplication_lock(self):
        requests=[('import',{}),('structured_import',{'record_ids':[self.second['id']]}),('notebook_import',{'record_id':self.first['id']})]*2
        barrier=threading.Barrier(len(requests))
        def execute(request):
            method,params=request;barrier.wait(timeout=5)
            return self.call(method,path=str(self.file),**params)
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(requests)) as pool:
            results=list(pool.map(execute,requests))
        self.assertEqual(len({r['dataset']['id'] for r in results}),1)
        self.assertEqual(sum(not r['reused'] for r in results),1)
        state=self.call('state')['records']
        self.assertEqual(sum(r['kind']=='asset' for r in state),1)
        self.assertEqual(sum(r['kind']=='dataset' for r in state),1)
        self.assertEqual(sum(r['kind']=='record_file' for r in state),2)

    def test_same_bytes_in_other_project_are_not_cross_project_reused(self):
        first=self.imported(record_ids=[self.first['id']])
        other=self.call('record',project_id=None,kind='project',payload={'name':'Other'})['id']
        second=self.imported(project_id=other,record_ids=[])
        self.assertFalse(second['reused']);self.assertNotEqual(first['dataset']['id'],second['dataset']['id'])
        self.assertEqual(second['dataset']['project_id'],other)
        self.assertEqual(self.call('structured_state',project_id=other)['datasets'][0]['linkedRecords'],[])

    def test_parser_versions_and_excel_selection_do_not_collapse(self):
        from openpyxl import Workbook
        file=self.root/'selected.xlsx';book=Workbook();book.active.title='A';book.active.append(['x','y']);book.active.append([1,2]);sheet=book.create_sheet('B');sheet.append(['x','y']);sheet.append([3,4]);book.save(file);book.close()
        first=self.imported(path=str(file),options={'sheet':'A'},record_ids=[self.first['id']])
        second=self.imported(path=str(file),options={'sheet':'B'},record_ids=[])
        retry=self.imported(path=str(file),options={'sheet':'A'},record_ids=[])
        self.assertEqual(first['dataset']['id'],retry['dataset']['id']);self.assertTrue(retry['reused'])
        self.assertNotEqual(first['dataset']['id'],second['dataset']['id'])
        self.assertEqual(self.call('structured_preview',dataset_id=first['dataset']['id'])['preview'][0]['x'],'1')
        self.assertEqual(self.call('structured_preview',dataset_id=second['dataset']['id'])['preview'][0]['x'],'3')
        with patch('lab_parsers.current_version',return_value='synthetic-next-version'):
            newer=self.imported(path=str(file),options={'sheet':'A'},record_ids=[])
        self.assertNotEqual(newer['dataset']['id'],first['dataset']['id'])
        self.assertEqual(len(self.call('structured_state')['datasets']),3)
        self.assertEqual(sum(r['kind']=='asset' for r in self.call('state')['records']),1)

    def test_missing_data_and_original_bytes_are_not_imputed_or_modified(self):
        raw=self.file.read_bytes();saved=self.imported(record_ids=[])
        preview=self.call('structured_preview',dataset_id=saved['dataset']['id'])
        self.assertEqual(preview['preview'][1]['value'],'')
        self.assertEqual(preview['preview'][2]['value'],'0')
        self.assertEqual(preview['sha256'],hashlib.sha256(raw).hexdigest())
        self.assertEqual(self.file.read_bytes(),raw)
        self.assertEqual((self.root/'lab'/saved['asset']['payload']['relative_path']).read_bytes(),raw)

    def test_changed_bytes_at_same_path_create_new_dataset_without_overwriting_old(self):
        original=self.file.read_bytes();first=self.imported(record_ids=[self.first['id']])
        changed=b'sample_id,value\nA,7\nB,8\n';self.file.write_bytes(changed)
        second=self.imported(record_ids=[self.second['id']])
        self.assertFalse(second['reused']);self.assertNotEqual(first['dataset']['id'],second['dataset']['id'])
        self.assertEqual((self.root/'lab'/first['asset']['payload']['relative_path']).read_bytes(),original)
        self.assertEqual((self.root/'lab'/second['asset']['payload']['relative_path']).read_bytes(),changed)
        self.assertEqual(self.call('structured_preview',dataset_id=first['dataset']['id'])['preview'][0]['value'],'1')
        self.assertEqual(self.call('structured_preview',dataset_id=second['dataset']['id'])['preview'][0]['value'],'7')
        self.assertEqual(self.file.read_bytes(),changed)

    def test_identical_bytes_under_another_filename_reuse_original_asset_metadata(self):
        first=self.imported(record_ids=[]);renamed=self.root/'不同来源 同内容.csv';renamed.write_bytes(self.file.read_bytes())
        before=self.stored_rows();retry=self.imported(path=str(renamed),record_ids=[])
        self.assertTrue(retry['reused']);self.assertEqual(retry['dataset']['id'],first['dataset']['id'])
        self.assertEqual(before,self.stored_rows())
        assets=[r for r in self.call('state')['records'] if r['kind']=='asset']
        self.assertEqual(len(assets),1);self.assertEqual(assets[0]['payload']['filename'],self.file.name)
        # The existing immutable archive retains its first filename. This API
        # does not claim to persist a separate historical path for every retry.
        self.assertNotIn('path',assets[0]['payload']['source'])

    def test_declared_replicates_allow_missing_unit_without_inference(self):
        structure={'schemaVersion':1,'domain':'battery','role':'researcher','sampleId':'','experimentalUnitId':'','replicateKind':'independent','fields':{'activeMass':None,'temperature':0},'steps':[]}
        for kind in ('independent','repeated'):
            s=copy.deepcopy(structure);s['replicateKind']=kind
            saved=self.record('Incomplete '+kind,structuredExperiment=s)
            self.assertEqual(saved['payload']['structuredExperiment'],s)
            imported=self.imported(record_ids=[saved['id']])
            context=self.call('structured_context',dataset_id=imported['dataset']['id'],record_ids=[saved['id']])
            self.assertEqual(context['records'][0]['structuredExperiment'],s)
            self.assertTrue(any('不证明独立重复' in warning for warning in context['limitations']))
            result=self.call('structured_export',record_ids=[saved['id']]);folder=Path(result['directory'])
            manifest=json.loads((folder/'experiment.json').read_text())
            self.assertEqual(manifest['records'][0]['payload']['structuredExperiment'],s)
            self.assertIn('user-declared',manifest['provenance']['replicates'])
            fields=list(csv.DictReader((folder/'fields.csv').read_text().splitlines()))
            self.assertEqual(next(f for f in fields if f['field']=='activeMass')['value'],'')
            self.assertEqual(next(f for f in fields if f['field']=='temperature')['value'],'0')
        # Completely absent identifiers remain absent, rather than synthesized.
        del structure['sampleId'];del structure['experimentalUnitId']
        self.assertEqual(self.record('Absent IDs',structuredExperiment=structure)['payload']['structuredExperiment'],structure)


if __name__=='__main__':unittest.main()
