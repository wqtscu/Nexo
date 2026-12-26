"""Replay simulated bench notes against the project's read-only Neware acceptance data."""
import hashlib
import argparse
import base64
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from lab_store import run


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--sample-label-image',type=Path,help='A synthetic QR image containing sample_id=Duo-20241125-cycle-1')
    options=parser.parse_args()
    base = ROOT / 'build' / 'field-link-verification'
    base.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(dir=base))
    inputs = sorted((ROOT / 'test-data' / '电化学数据').glob('*.ndax'))
    expected = {
        '25-1-': 'HE-20241125-cycle-1', '25-2-': 'HE-20241125-cycle-2',
        '25-3-': 'HE-20241125-cycle-3', '25-4-': 'HE-20241125-rate-1',
        '25-5-': 'HE-20241125-rate-2', '25-6-': 'Duo-20241125-cycle-1',
        '25-7-': 'Duo-20241125-cycle-2[3-4.5]',
        '25-8-Duo-20241125-cycle-1[3-4.3]': 'Duo-20241125-cycle-1[3-4.3]',
        '25-8-Duo-20241125-cycle-1[3-4.5]': 'Duo-20241125-cycle-1[3-4.5]'}
    assert len(inputs) == len(expected), 'This acceptance pack requires the nine reference NDAX files.'
    def call(method, **params):
        return run({'root': str(output / 'library'), 'method': method, 'params': params})
    pid = call('record', kind='project', payload={'name': '现场关联离线验收'})['id']
    events, attachments = [], []
    if options.sample_label_image:
        raw=options.sample_label_image.read_bytes()
        attachments.append({'id':'label','filename':'bench.png','sha256':hashlib.sha256(raw).hexdigest(),
                            'base64':base64.b64encode(raw).decode()})
    for i, sample in enumerate(expected.values(), 1):
        # One observation is intentionally missing and one sample has two observations.
        for index in range(0 if i == 3 else 2 if i == 4 else 1):
            rid = f'bench-{i}-{index}'
            events.append({'id': rid, 'record_id': rid, 'kind': 'note', 'base_revision': 0,
                           'payload': {'name': '现场记录', 'notes': f'样品编号：{sample}，模拟现场观察。'}})
            if attachments and i==6:
                events[-1].update(payload={'name':'现场照片','notes':'模拟现场观察，拍下上机标签。'},attachments=['label'])
    exchange = output / 'simulated-captures.vflab'
    exchange.write_text(json.dumps({'format': 'voltfigure.capture', 'schema': 1, 'project_id': pid,
                                    'events': events, 'attachments': attachments}, ensure_ascii=False))
    call('exchange_import', project_id=pid, path=str(exchange))
    assert call('exchange_import', project_id=pid, path=str(exchange))['duplicates'] == len(events)
    rows = []
    for file in inputs:
        sha = hashlib.sha256(file.read_bytes()).hexdigest()
        key, = [key for key in expected if key in file.name]
        number = list(expected).index(key) + 1
        result = call('structured_import', project_id=pid, path=str(file))
        match = result['fieldMatch']
        assert match['status'] == {3: 'awaiting_record', 4: 'ambiguous'}.get(number, 'linked'), (file.name, match)
        if match['status'] == 'linked':
            assert match['recordId'] == f'bench-{number}-0'
            assert match['evidence']['sourceField'] == 'TestInfo.xml/SN'
            assert match['evidence']['value'] == expected[key]
            assert match['evidence']['sourceSHA256'] == sha
            if attachments and number==6:
                assert match['evidence']['field']=='photoLabel'
                assert match['evidence']['imageSHA256']==attachments[0]['sha256']
            snap = call('structured_context', project_id=pid, dataset_id=result['dataset']['id'],
                        record_ids=[match['recordId']])
            assert snap['links'][0]['evidence'] == match['evidence'] and snap['dataset']['sha256'] == sha
            anchor = snap['links'][0]['verifiedObservation']
            assert anchor['recordId'] == match['recordId'] and anchor['sha256'] == snap['records'][0]['recordHash']
            match['verifiedObservation'] = anchor
        else:
            assert result['linked_record_ids'] == []
        assert hashlib.sha256(file.read_bytes()).hexdigest() == sha
        rows.append({'file': file.name, 'sha256': sha, 'rows': result['dataset']['payload']['rows'],
                     'expected': expected[key], **match})
        print(file.name, match['status'], flush=True)
    report = {'input': 'Nine original NDAX files with simulated offline notes', 'networkUsed': False,
              'photoOnlyVerified':bool(attachments),'total': len(rows), 'totalRows':sum(r['rows'] for r in rows),
              'linked': sum(r['status'] == 'linked' for r in rows),
              'ambiguous': sum(r['status'] == 'ambiguous' for r in rows),
              'missing': sum(r['status'] == 'awaiting_record' for r in rows),
              'wrongLinks':sum(r['evidence']['value']!=r['expected'] for r in rows if r['status']=='linked'), 'cases': rows}
    receipt = output / 'report.json'
    receipt.write_text(json.dumps(report, indent=2, ensure_ascii=False))
    print(receipt)


if __name__ == '__main__':
    main()
