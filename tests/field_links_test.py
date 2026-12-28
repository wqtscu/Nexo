import base64
import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from lab_store import run


class FieldLinksTest(unittest.TestCase):
    def setUp(self):
        base = ROOT / 'build' / 'field-link-tests'
        base.mkdir(parents=True, exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=base)
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.project = self.call('record', kind='project', payload={'name': 'Cell measurements'})['id']

    def call(self, method, **params):
        return run({'root': str(self.root / 'library'), 'method': method,
                    'params': {'project_id': getattr(self, 'project', None), **params}})

    def capture(self, rid, text, photo=None, **extra):
        if photo is None:
            photo = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9kAAAAASUVORK5CYII=')
        attachment = {'id': 'photo', 'filename': 'bench.png', 'base64': base64.b64encode(photo).decode(),
                      'sha256': hashlib.sha256(photo).hexdigest()}
        event = {'id': 'event-' + rid, 'kind': 'note', 'record_id': rid, 'base_revision': 0,
                 'recorded_at': '2026-12-07T09:30:00+08:00', 'payload': {'notes': text, **extra}, 'attachments': ['photo']}
        file = self.root / 'offline.vflab'
        file.write_text(json.dumps({'format': 'voltfigure.capture', 'schema': 1, 'project_id': self.project,
                                    'events': [event], 'attachments': [attachment]}))
        return self.call('exchange_import', path=str(file))

    def upload(self, body='sample_id,time_s\nC-007,1\nC-007,2\n', name='C-999.csv', **extra):
        file = self.root / name
        file.write_text(body)
        return self.call('structured_import', path=str(file), **extra)

    def data(self, dataset):
        return next(d for d in self.call('structured_state')['datasets'] if d['id'] == dataset)

    @unittest.skipUnless(os.environ.get('NEXO_SAMPLE_LABEL_HOST'), 'requires the local Nexo sample label reader')
    def test_photo_only_sample_code_is_read_from_archived_pixels(self):
        # Generated QR containing sample_id=C-007, with no EXIF, filename or text hint.
        photo = base64.b64decode(
            'iVBORw0KGgoAAAANSUhEUgAAAbwAAAG8AQAAAACNyy1yAAAB2klEQVR42u2cS25DIQxFr6vOzQ6y/2VlB7ACd2Dg5dGMMiioOihCLyFncmU5xp9Y6KPVvvThAgQEBAQEBAQEBAQEBAQE3A/aXEVWpGZvj1AVcD/okUtSPM0ekZZp5XaEqoAngJfn9FCz/lqOUBXwJNDMokoed/tEHMAjwXStHogDeAb4/frmskuv5jVaUbNYjlAVcDvY+l3/igQe0cOAX0eoCrjRry6eM8atKt44VVQF/HtQMVYmpq4A1SOqJOWe35zJq6ioCrjPVqWoiqrruZvlMNdpqNgq4BlgJv9nuUoe9lgKAagKuDUP4NXUrTQyW9VKjNiVPADgOTHA/MWXj9g1T2fU6sSrgKfEq7eWgGG3/cLli0mjKuBOvzr9583NjjsXdyvAc+pWM7MarYRkXk0KyTzMwyTziqqA2201U//dLPNi1ax/3gxVAXeD9rY3ZbjTqrkvtS1mrgF1xFxAtgdkG0DPuI50FqoC6qi5gJcy1pWwavSuAOq0uYAsXfUCVls6rFAV8CAwnpbu1IrmBFZEMBsIeFTOah0NGM92aw5EVcCd4Ez+ZwBgpbdbX9crVAXUGTXW6U79pYY19lvpiroVoI7Ir4r/tAQEBAQEBAQEBAQEBAQE/IfgD46IaqXRYijUAAAAAElFTkSuQmCC')
        uploaded = self.upload()
        record = self.capture('labelled', '封口后拍照。', photo=photo)['applied'][0]
        linked, = self.data(uploaded['dataset']['id'])['linkedRecords']
        proof = linked['matchEvidence']
        self.assertEqual((linked['id'],proof['field'],proof['quote']), ('labelled','photoLabel','sample_id=C-007'))
        self.assertEqual(proof['assetId'], record['payload']['attachment_ids'][0])
        self.assertEqual(proof['imageSHA256'], hashlib.sha256(photo).hexdigest())
        params = {'dataset_id':uploaded['dataset']['id'], 'record_ids':[record['id']]}
        self.assertEqual(self.call('structured_context',**params)['links'][0]['verifiedObservation']['revision'],record['revision'])
        original = self.root / 'library' / 'blobs' / (proof['imageSHA256']+'.png')
        original.chmod(0o600)
        original.write_bytes(b'changed synthetic attachment')
        with self.assertRaisesRegex(ValueError,'照片校验失败'):
            self.call('structured_context',**params)
        original.write_bytes(photo)
        self.capture('different', '样品编号：C-008。', photo=photo)
        self.assertEqual(self.data(uploaded['dataset']['id'])['linkedRecords'], [])
        self.assertEqual(self.upload()['fieldMatch']['status'],'conflicting_observation')

    def test_offline_capture_and_file_link_with_original_evidence_and_replay(self):
        note = '样品编号：C-007，第二次测量时电极边缘出现裂纹。'
        applied = self.capture('bench-1', note)
        record = applied['applied'][0]
        self.assertEqual((applied['requires_review'], applied['network_used']), (0, False))
        self.assertEqual(len(record['payload']['attachment_ids']), 1)
        result = self.upload()
        dataset = result['dataset']['id']
        self.assertEqual(result['linked_record_ids'], ['bench-1'])
        evidence = result['fieldMatch']['evidence']
        self.assertEqual((evidence['quote'], evidence['sourceField']), ('样品编号：C-007', 'sample_id'))
        self.assertEqual(evidence['sourceSHA256'], hashlib.sha256((self.root / 'C-999.csv').read_bytes()).hexdigest())
        frozen = self.call('structured_context', dataset_id=dataset, record_ids=['bench-1'])
        self.assertEqual(frozen['links'][0]['evidence'], evidence)
        self.assertEqual(frozen['dataset']['sha256'], evidence['sourceSHA256'])
        self.assertEqual(self.data(dataset)['linkedRecords'][0]['matchEvidence'], evidence)
        self.assertEqual(self.capture('bench-1', note)['duplicates'], 1)
        again = self.upload()
        self.assertTrue(again['reused'])
        self.assertEqual(again['fieldMatch']['linkId'], result['fieldMatch']['linkId'])
        self.assertEqual(self.data(dataset)['linkedRecords'][0]['linkRevision'], 1)
        anchor = frozen['links'][0]['verifiedObservation']
        for index in range(4):
            record = self.call('record',kind=record['kind'],id=record['id'],expected_revision=record['revision'],
                               payload={**record['payload'],'name':'追加观察 '+str(index)})
        refreshed = self.call('structured_context',dataset_id=dataset,record_ids=['bench-1'])
        self.assertEqual(refreshed['records'][0]['revision'],record['revision'])
        self.assertEqual(refreshed['links'][0]['verifiedObservation'],anchor)
        self.assertEqual(anchor['sha256'],frozen['records'][0]['recordHash'])

    def test_late_record_ambiguity_manual_resolution_and_restores(self):
        upload = self.upload()
        dataset = upload['dataset']['id']
        self.assertEqual(upload['fieldMatch']['status'], 'awaiting_record')
        self.capture('first', '样品 C-007。观察到裂纹。')
        self.assertEqual([r['id'] for r in self.data(dataset)['linkedRecords']], ['first'])
        self.capture('second', '样品 C-007。另一次测量。')
        self.assertEqual(self.data(dataset)['linkedRecords'], [])
        self.assertEqual(self.data(dataset)['fieldMatchStatus'],'ambiguous')
        self.assertEqual(self.upload()['fieldMatch']['status'], 'ambiguous')
        self.call('trash', id='second', expected_revision=1)
        self.assertEqual([r['id'] for r in self.data(dataset)['linkedRecords']], ['first'])
        self.call('trash_restore', id='second')
        self.assertEqual(self.data(dataset)['linkedRecords'], [])
        self.call('structured_set_links', dataset_id=dataset, record_ids=['second'],
                  expected_links_fingerprint=self.data(dataset)['linksFingerprint'])
        self.assertEqual(self.upload()['fieldMatch']['status'], 'manual')
        self.call('structured_set_links', dataset_id=dataset, record_ids=[],
                  expected_links_fingerprint=self.data(dataset)['linksFingerprint'])
        self.call('trash', id='second', expected_revision=1)
        self.assertEqual(self.upload()['fieldMatch']['status'], 'manual')
        self.assertEqual(self.data(dataset)['linkedRecords'], [])

    def test_no_cross_project_approximate_multisample_or_plan_links(self):
        other = self.call('record', project_id=None, kind='project', payload={'name': 'Other'})['id']
        self.call('record', project_id=other, kind='operation', payload={'name': 'Other', 'notes': '样品编号：C-007'})
        self.capture('plan', '样品编号：C-007', status='planned')
        self.call('record',kind='experiment',payload={'name':'Unstarted','notes':'样品编号：C-007'})
        self.call('record',kind='operation',origin='simulation',payload={'name':'Simulation','notes':'样品编号：C-007'})
        self.capture('reference', '未使用样品编号 C-007；样品编号：C-007 或 C-008')
        self.capture('correction', '样品 C-007，更正为 C-008。')
        self.capture('lowercase', '样品编号：c-007')
        self.assertEqual(self.upload()['linked_record_ids'], [])
        self.capture('record', '样品编号：C-007，实测。')
        for body in ('sample_id,y\nC-007,1\nC-008,2', 'sample_id,y\nC-007,1\n,2',
                     'sample_id,cell_id,y\nC-007,C-008,1', 'value,y\nC-007,1'):
            response = self.upload(body=body, name='C-007.csv')
            self.assertEqual(response['fieldMatch']['status'], 'no_identifier')
            self.assertEqual(response['linked_record_ids'], [])
        delayed = self.upload(name='manual.csv', body='sample_id,y\nC-007,3', record_ids=[])
        self.assertEqual(delayed['linked_record_ids'], [])
        self.assertNotIn('fieldMatch', delayed)
        retried=self.upload(name='manual.csv', body='sample_id,y\nC-007,3')
        self.assertEqual(retried['fieldMatch']['status'],'manual')
        self.assertEqual(self.data(delayed['dataset']['id'])['linkedRecords'],[])


if __name__ == '__main__':
    unittest.main()
