"""Recompute a portable analysis archive without VoltFigure or a model API."""
import json,shutil,tempfile
from pathlib import Path
from lab_store import Store,dumps,sha
from lab_parsers import digest
from lab_analysis import calculate

def replay(root):
    root=Path(root).resolve();manifest=json.loads((root/'manifest.json').read_text())
    for relative,expected in manifest['files'].items():
        file=(root/relative).resolve()
        if root not in file.parents or digest(file)!=expected:raise ValueError('Archive integrity failure: '+relative)
    old=json.loads((root/'metadata/analysis.json').read_text());records=json.loads((root/'metadata/records.json').read_text())
    with tempfile.TemporaryDirectory(prefix='.recompute-',dir=root) as temp:
        folder=Path(temp);shutil.copytree(root/'blobs',folder/'blobs');s=Store(folder)
        try:
            with s.db:
                for r in records:
                    s.db.execute('INSERT OR REPLACE INTO records VALUES(?,?,?,?,?,?,?,?,?)',(r['id'],r['project_id'],r['kind'],r['revision'],dumps(r['payload']),r['origin'],r['state'],r['created_at'],r['updated_at']))
                    s.db.execute('INSERT OR REPLACE INTO revisions VALUES(?,?,?,?)',(r['id'],r['revision'],dumps(r),sha(r)))
                result=calculate(s,old['project_id'],old['payload']['recipe'],recompute=True)
                report={'matches':result['payload']['result_hash']==old['payload']['result_hash'],'expected':old['payload']['result_hash'],'actual':result['payload']['result_hash'],'input_assets':len(old['payload']['inputs']),'network_used':False}
                (root/'verification.json').write_text(dumps(report));return report
        finally:s.close()
if __name__=='__main__':
    report=replay(Path(__file__).resolve().parent.parent);print(dumps(report));raise SystemExit(0 if report['matches'] else 1)
