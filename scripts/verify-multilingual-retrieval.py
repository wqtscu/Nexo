"""Measure physical-page retrieval for fixed Chinese questions on three public English papers."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from literature_store import Store
from literature_multilingual import SPACE


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pdf-dir', required=True, type=Path)
    args = parser.parse_args()
    fixture = json.loads((ROOT / 'shared/tests/fixtures/multilingual-pages.json').read_text())
    os.environ.setdefault('NEXO_MULTILINGUAL_MODEL', str(ROOT / 'work/retrieval/multilingual-e5-small'))
    parent = ROOT / 'build/multilingual-retrieval'
    parent.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(dir=parent))
    store = Store(work / 'library')
    try:
        project = store.projectCreate({'name':'Public cross-language retrieval test'})['project']['id']
        documents = {}
        for key, paper in fixture['documents'].items():
            file = args.pdf_dir.resolve() / paper['file']
            assert hashlib.sha256(file.read_bytes()).hexdigest() == paper['sha256'], key
            job = store.jobCreate({'projectId':project,'paths':[str(file)]})
            row, = store.jobRun({'jobId':job['jobId']})['items']
            doc = store.db.execute('SELECT id,active_revision,sha256 FROM documents WHERE id=?',(row['documentId'],)).fetchone()
            assert doc['sha256'] == paper['sha256']
            documents[key] = doc
        start = time.monotonic()
        indexed = store.indexSentences({})
        vector_count = store.db.execute('SELECT COUNT(*) FROM chunk_vectors WHERE space=?',(SPACE,)).fetchone()[0]
        assert indexed['status']=='complete' and vector_count>0, indexed
        report = {'modelSpace':SPACE,'indexedPassages':vector_count,'indexSeconds':round(time.monotonic()-start,2),
                  'frozenQuestionsSHA256':hashlib.sha256((ROOT/'shared/tests/fixtures/multilingual-pages.json').read_bytes()).hexdigest(),
                  'cases':[], 'metrics':{}}
        for case in fixture['questions']:
            doc = documents[case['paper']]
            item = {'id':case['id'],'query':case['query'],'paper':case['paper'],'expectedPages':case['pages']}
            for scope in ('paper','library'):
                params = {'projectId':project,'queries':[case['query']],'distinctPages':True,'limit':6}
                if scope=='paper':
                    params.update(documentId=doc['id'],indexRevision=doc['active_revision'],readerEvidence=True)
                for mode in ('lexical','hybrid'):
                    result = store.search({**params,'retrieval':mode})
                    matches = [hit for hit in result['items'] if hit['sha256']==doc['sha256'] and hit['page'] in case['pages']]
                    if matches:
                        hit = matches[0]
                        source = store.source({'projectId':project,'documentId':hit['documentId'],'page':hit['page'],
                                               'expectedSha256':hit['sha256'],'indexRevision':hit['indexRevision']})
                        assert source['pageText'] and source['page']==hit['page'] and source['indexRevision']==doc['active_revision']
                    item[scope+'_'+mode] = {'rank':result['items'].index(matches[0])+1 if matches else None,
                                           'candidates':[(h['sha256'],h['page']) for h in result['items']]}
            report['cases'].append(item)
        for scope in ('paper','library'):
            for mode in ('lexical','hybrid'):
                label = scope+'_'+mode
                ranks = [item[label]['rank'] for item in report['cases']]
                report['metrics'][label] = {f'hitAt{k}':sum(r is not None and r<=k for r in ranks) for k in (1,3,6)}
        path = work/'report.json'
        path.write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n')
        print(path, report['metrics'],flush=True)
    finally:
        store.db.close()


if __name__=='__main__':
    main()
