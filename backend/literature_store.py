"""Transactional local literature catalog. Managed PDFs are immutable revisions.

No network, model downloads, or writes to original files occur here.
The independent CLI is consumed by app/literature/literature.cjs, allowing chat and catalog reads
while a separate indexing process runs. SQLite WAL readers never wait for PDF parsing.
"""
from __future__ import annotations
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import sys
import time
import uuid
from pathlib import Path
from literature_attachment import doi_key, text_key, verify_attachment, bibliographic_text
from literature_pdf import PARSER, MAX_PDF_BYTES, bibliography_span, supplement_spans, structured_chunks, extract_pages, legacy_reading_headings, normalized_text, query_tokens, search_tokens
from literature_retrieval import indexed_features, fuse_rankings, identifier_pattern, rank_sparse
import literature_semantic
from literature_evidence import select_evidence

def now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def uid(prefix):
    return prefix + '_' + uuid.uuid4().hex


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(256 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def js(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def linked(path):
    if path.is_symlink() or getattr(path, 'is_junction', lambda: False)():
        return True
    try:
        return bool(getattr(path.lstat(), 'st_file_attributes', 0) & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0))
    except OSError:
        return False


def section_parts(start, end, supplements):
    """Partition a stored range by the physical-page offsets of printed supplements."""
    at = start
    for low, high, heading in supplements:
        low, high = max(start,low), min(end,high)
        if low >= high:
            continue
        if at < low:
            yield at, low, None
        yield low, high, heading
        at = high
    if at < end:
        yield at, end, None


def corrected_page_sections(meta, supplements):
    if not supplements or not any(b.get('sectionRole')=='references' for b in meta.get('blocks',[])):
        return meta
    blocks = []
    for block in meta['blocks']:
        if block.get('sectionRole')!='references':
            blocks.append(block)
            continue
        for start,end,heading in section_parts(block['startOffset'],block['endOffset'],supplements):
            part = dict(block,startOffset=start,endOffset=end)
            if heading:
                part.update(sectionTitle=heading,sectionRole='other',startsSection=False)
            blocks.append(part)
    roles = {b.get('sectionRole','other') for b in blocks}
    headings = {b.get('sectionTitle') for b in blocks}
    return dict(meta,blocks=blocks,sectionRole=next(iter(roles)) if len(roles)==1 else 'other',
                sectionTitle=next(iter(headings)) if len(headings)==1 else None)


def section_outline(pages):
    outline, last = [], None
    for page in pages:
        for block in page.get('blocks',[]):
            title=block.get('sectionTitle')
            identity=(title,block.get('sectionRole','other'))
            if title and identity!=last:
                outline.append({'title':title,'role':identity[1],'page':page['page'],'pageLabel':page['pageLabel']})
                last=identity
    return outline


import literature_tables

class Store:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self._legacy_supplements = {}
        self._legacy_outlines = {}
        self.root.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.root / 'library.sqlite3', timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA foreign_keys=ON')
        if self.db.execute('PRAGMA journal_mode').fetchone()[0].lower() != 'wal':
            self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('PRAGMA busy_timeout=10000')
        schema = self.db.execute('PRAGMA user_version').fetchone()[0]
        if schema not in (0,1,2,3,4,5):
            raise ValueError('此文献库来自更新版本，请升级应用后打开')
        if schema == 0:
            schema_sql = '''
        CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,archived_at TEXT);
        CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),sha256 TEXT NOT NULL,managed_path TEXT,title TEXT NOT NULL,metadata_json TEXT NOT NULL,status TEXT NOT NULL,page_count INTEGER NOT NULL DEFAULT 0,parser TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(project_id,sha256));
        CREATE TABLE IF NOT EXISTS sources(project_id TEXT NOT NULL REFERENCES projects(id),source_key TEXT NOT NULL,path TEXT,source_type TEXT NOT NULL,source_label TEXT,document_id TEXT NOT NULL REFERENCES documents(id),updated_at TEXT NOT NULL,PRIMARY KEY(project_id,source_key));
        CREATE TABLE IF NOT EXISTS pages(document_id TEXT NOT NULL REFERENCES documents(id),page INTEGER NOT NULL,label TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,error TEXT,PRIMARY KEY(document_id,page));
        CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),document_id TEXT NOT NULL REFERENCES documents(id),page INTEGER NOT NULL,ordinal INTEGER NOT NULL,start_offset INTEGER NOT NULL,end_offset INTEGER NOT NULL,text TEXT NOT NULL);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(chunk_id UNINDEXED,project_id UNINDEXED,document_id UNINDEXED,tokens,tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),status TEXT NOT NULL,phase TEXT NOT NULL,cancel_requested INTEGER NOT NULL DEFAULT 0,warnings_json TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS job_items(job_id TEXT NOT NULL REFERENCES jobs(id),ordinal INTEGER NOT NULL,candidate_json TEXT NOT NULL,status TEXT NOT NULL,error TEXT,document_id TEXT,PRIMARY KEY(job_id,ordinal));
        CREATE INDEX IF NOT EXISTS source_document ON sources(document_id);
        CREATE INDEX IF NOT EXISTS doc_project ON documents(project_id);
        CREATE INDEX IF NOT EXISTS chunk_document ON chunks(document_id,page);
        CREATE INDEX IF NOT EXISTS job_project ON jobs(project_id,status);
        PRAGMA user_version=1;
        '''
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                if self.db.execute('PRAGMA user_version').fetchone()[0] == 0:
                    for statement in schema_sql.split(';'):
                        if statement.strip():
                            self.db.execute(statement)

        if schema < 2:
            self._migrate_v2()
        if schema < 3 and self.db.execute('PRAGMA user_version').fetchone()[0] == 2:
            self._migrate_v3()
        if schema < 4 and self.db.execute('PRAGMA user_version').fetchone()[0] == 3:
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                if self.db.execute('PRAGMA user_version').fetchone()[0] == 3:
                    self.db.execute('CREATE TABLE chunk_vectors(chunk_id TEXT PRIMARY KEY REFERENCES chunks(id),encoder TEXT NOT NULL,space TEXT,vector BLOB)')
                    self.db.execute('CREATE TABLE sentence_model(id INTEGER PRIMARY KEY CHECK(id=1),encoder TEXT NOT NULL)')
                    self.db.execute('PRAGMA user_version=4')
        if schema < 5:
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                if self.db.execute('PRAGMA user_version').fetchone()[0] == 4:
                    self.db.execute('ALTER TABLE chunk_vectors RENAME TO old_vectors')
                    self.db.execute('''CREATE TABLE chunk_vectors(chunk_id TEXT NOT NULL REFERENCES chunks(id),
                        encoder TEXT NOT NULL, space TEXT, vector BLOB, PRIMARY KEY(chunk_id, encoder)) WITHOUT ROWID''')
                    self.db.execute('INSERT INTO chunk_vectors SELECT chunk_id,encoder,space,vector FROM old_vectors')
                    self.db.execute('DROP TABLE old_vectors')
                    self.db.execute('PRAGMA user_version=5')

    def saveWritingExcerpt(self, args):
        from literature_writing import cited_references, prepare

        value = args['verified']
        project_id, document_id, revision = value['projectId'], value['documentId'], value['indexRevision']
        page = value['page']
        pin = self.db.execute('''SELECT r.parser, r.metadata_json FROM index_revisions r
            JOIN documents d ON d.id=r.document_id JOIN revision_pages p ON p.revision_id=r.id
            WHERE d.project_id=? AND d.id=? AND r.id=? AND p.page=?''',(project_id,document_id,revision,page)).fetchone()
        if not pin:
            raise ValueError('选区来源已不可用')
        pinned = json.loads(pin['metadata_json']).get('sha256')
        if pinned and pinned != value['sha256']:
            raise ValueError('选区的 PDF 版本已变化')
        prepare(self.db)
        existing = self.db.execute('SELECT payload FROM writing_excerpts WHERE id=?',(value['id'],)).fetchone()
        if existing:
            return json.loads(existing['payload'])
        paper = args['paper']
        references = cited_references(self, {**paper,'parser':pin['parser']}, revision, value['excerpt'], args.get('raisedMarkers',[]))
        record = {**value,'createdAt':now(),'paper':paper,'references':references}
        record['kind'] = 'method' if args.get('method') else 'excerpt'
        if args.get('method'):
            record['method'] = args['method']
        if args.get('translation'):
            record['translation'] = args['translation']
        with self.db:
            self.db.execute('INSERT OR IGNORE INTO writing_excerpts VALUES(?,?,?,?)',
                            (value['id'],project_id,record['createdAt'],js(record)))
        return self.writingExcerpt({'id':value['id'],'projectId':project_id})

    def writingExcerpts(self, args):
        from literature_writing import list_excerpts, prepare

        prepare(self.db)
        return list_excerpts(self.db, args)

    def writingExcerpt(self, args):
        from literature_writing import prepare

        prepare(self.db)
        row = self.db.execute('SELECT payload FROM writing_excerpts WHERE id=? AND (? IS NULL OR project_id=?)',
                              (args['id'],args.get('projectId'),args.get('projectId'))).fetchone()
        if not row:
            raise ValueError('此素材不存在或不在当前集合')
        return json.loads(row['payload'])

    def removeWritingExcerpt(self, args):
        from literature_writing import prepare

        prepare(self.db)
        with self.db:
            return {'removed':self.db.execute('DELETE FROM writing_excerpts WHERE id=?',(args['id'],)).rowcount>0}

    def methodPassages(self, args):
        """Prefer printed Methods blocks on the exact revision opened by the reader."""
        source = self.source({**args,'includeArchived':True,'evidenceOnly':True})
        project = source['document']['projectId']
        if not source['path'] or not source['indexRevision']:
            raise ValueError('请先收录可检索的论文 PDF')
        rows = self.db.execute('''SELECT page,section_title AS sectionTitle,text FROM chunks
            WHERE project_id=? AND document_id=? AND revision_id=? AND section_role='methods'
              AND block_type='text'
            ORDER BY page,ordinal LIMIT 40''',(project,source['document']['id'],source['indexRevision'])).fetchall()
        # Pick evenly within the bounded Methods section so two short pages do not consume the budget.
        count = min(9,len(rows))
        passages = [dict(rows[i*(len(rows)-1)//max(1,count-1)]) for i in range(count)]
        current = {'page':source['page'],'sectionTitle':source['sectionTitle'],'text':source['pageText'][:6000]}
        return {'indexRevision':source['indexRevision'],'sha256':source['document']['sha256'],
                'passages':passages,'current':current}

    def _migrate_v2(self):
        # One transaction. Concurrent read-worker startups recheck after locking.
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('PRAGMA user_version').fetchone()[0] >= 2:
                return
            self.db.execute('ALTER TABLE documents ADD COLUMN active_revision TEXT')
            for name,definition in [('revision_id','TEXT'),('section_title','TEXT'),('section_role',"TEXT NOT NULL DEFAULT 'other'"),('block_type',"TEXT NOT NULL DEFAULT 'text'"),('quality_json',"TEXT NOT NULL DEFAULT '[]'"),('raw_ranges_json',"TEXT NOT NULL DEFAULT '[]'")]:
                self.db.execute('ALTER TABLE chunks ADD COLUMN '+name+' '+definition)
            self.db.execute('CREATE TABLE index_revisions(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id),parser TEXT,metadata_json TEXT NOT NULL,created_at TEXT NOT NULL)')
            self.db.execute('CREATE TABLE revision_pages(revision_id TEXT NOT NULL REFERENCES index_revisions(id),page INTEGER NOT NULL,label TEXT NOT NULL,text TEXT NOT NULL,raw_text TEXT NOT NULL,status TEXT NOT NULL,error TEXT,metadata_json TEXT NOT NULL,PRIMARY KEY(revision_id,page))')
            self.db.execute('CREATE INDEX chunk_revision ON chunks(revision_id,page)')
            for document in self.db.execute('SELECT * FROM documents WHERE managed_path IS NOT NULL').fetchall():
                revision=document['id']+':legacy'
                self.db.execute('INSERT INTO index_revisions VALUES(?,?,?,?,?)',(revision,document['id'],document['parser'],js({'outline':[],'qualityWarnings':['旧解析版本，未提供章节或独立原始提取文本']}),document['updated_at']))
                self.db.execute('UPDATE documents SET active_revision=? WHERE id=?',(revision,document['id']))
                self.db.execute('UPDATE chunks SET revision_id=? WHERE document_id=?',(revision,document['id']))
                self.db.execute('INSERT INTO revision_pages SELECT ?,page,label,text,text,status,error,? FROM pages WHERE document_id=?',(revision,js({'sectionRole':'other','qualityWarnings':['旧解析版本，未提供章节或独立原始提取文本'],'offsetSemantics':'legacy offsets address preserved legacy pageText'}),document['id']))
            self.db.execute('PRAGMA user_version=2')

    def _migrate_v3(self):
        # FTS rowids are stable even when SQLite vacuums its ordinary tables.
        # Only the postings are new. The existing FTS entry owns the chunk ID.
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('PRAGMA user_version').fetchone()[0] >= 3:
                return
            self.db.execute("CREATE VIRTUAL TABLE chunk_grams USING fts5(terms,content='')")
            self.db.execute('CREATE TABLE gram_backfill(through INTEGER NOT NULL, last INTEGER NOT NULL)')
            self.db.execute('INSERT INTO gram_backfill SELECT 0,max(rowid) FROM chunk_fts HAVING max(rowid)>0')
            self.db.execute('PRAGMA user_version=3')

    def backfillSearch(self, args):
        while True:
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                pending = self.db.execute('SELECT through,last FROM gram_backfill').fetchone()
                if not pending:
                    return {'complete':True}
                rows = self.db.execute('''SELECT f.rowid,c.text FROM chunk_fts f JOIN chunks c ON c.id=f.chunk_id
                    WHERE f.rowid>? AND f.rowid<=? ORDER BY f.rowid LIMIT 256''',tuple(pending)).fetchall()
                self.db.executemany('INSERT INTO chunk_grams(rowid,terms) VALUES(?,?)',
                    ((row[0],' '.join(indexed_features(row[1]))) for row in rows))
                if not rows or rows[-1][0] >= pending['last']:
                    self.db.execute('DELETE FROM gram_backfill')
                    return {'complete':True}
                self.db.execute('UPDATE gram_backfill SET through=?',(rows[-1][0],))

    def indexSentences(self, args):
        return literature_semantic.maintain(self.db)

    def project(self, project_id, active=False):
        r = self.db.execute('SELECT * FROM projects WHERE id=?', (str(project_id),)).fetchone()
        if not r:
            raise ValueError('文献项目不存在')
        if active and r['archived_at']:
            raise ValueError('文献项目已归档，请先恢复')
        counts = self.db.execute('SELECT count(DISTINCT d.id),count(DISTINCT CASE WHEN d.status IN (\'indexed\',\'partial\') THEN d.id END) FROM documents d JOIN sources s ON s.document_id=d.id WHERE d.project_id=?', (r['id'],)).fetchone()
        job = self.db.execute("SELECT id FROM jobs WHERE project_id=? AND status IN ('queued','running','cancelling') ORDER BY created_at DESC LIMIT 1", (r['id'],)).fetchone()
        latest = self.db.execute('SELECT id FROM jobs WHERE project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1', (r['id'],)).fetchone()
        return {'id': r['id'], 'name': r['name'], 'documentCount': counts[0], 'indexedCount': counts[1], 'createdAt': r['created_at'], 'updatedAt': r['updated_at'], 'archivedAt': r['archived_at'], 'activeJobId': job['id'] if job else None, 'latestJobId': latest['id'] if latest else None}

    def projects(self, args):
        rows = self.db.execute('SELECT id FROM projects ' + ('' if args.get('includeArchived') else 'WHERE archived_at IS NULL ') + 'ORDER BY updated_at DESC,id').fetchall()
        indexed = bool(literature_semantic.configured() and self.db.execute('SELECT 1 FROM chunk_vectors v JOIN sentence_model m ON m.encoder=v.encoder WHERE v.vector IS NOT NULL LIMIT 1').fetchone())
        return {'projects': [self.project(r['id']) for r in rows], 'capabilities': {'parser': PARSER, 'keywordSearch': True, 'semanticSearch': indexed, 'ocr': False}}

    def projectCreate(self, args):
        name = normalized_text(args.get('name'))[:200]
        if not name:
            raise ValueError('请填写文献项目名称')
        request_key = args.get('requestKey')
        if request_key is not None and (not isinstance(request_key, str) or not request_key or len(request_key) > 300):
            raise ValueError('项目请求标识无效')
        pid = 'lp_' + hashlib.sha256(request_key.encode()).hexdigest()[:32] if request_key else uid('lp')
        date = now()
        with self.db:
            self.db.execute('INSERT OR IGNORE INTO projects VALUES(?,?,?,?,NULL)', (pid, name, date, date))
        return {'project': self.project(pid)}

    def projectUpdate(self, args):
        pid = self.project(args.get('projectId'))['id']
        name = normalized_text(args.get('name'))[:200]
        if not name:
            raise ValueError('项目名称不能为空')
        with self.db:
            self.db.execute('UPDATE projects SET name=?,updated_at=? WHERE id=?', (name, now(), pid))
        return {'project': self.project(pid)}

    def projectArchive(self, args):
        pid = self.project(args.get('projectId'))['id']
        archived = args.get('archived', True)
        with self.db:
            self.db.execute('UPDATE projects SET archived_at=?,updated_at=? WHERE id=?', (now() if archived else None, now(), pid))
            if archived:
                self.db.execute("UPDATE jobs SET cancel_requested=1,status=CASE WHEN status='running' THEN 'cancelling' ELSE 'cancelled' END,updated_at=? WHERE project_id=? AND status IN ('queued','running')", (now(), pid))
        return {'project': self.project(pid)}

    def candidate_paths(self, args):
        candidates = list(args.get('candidates') or [])
        warnings = [value[:1000] for value in (args.get('inputWarnings') or [])[:200] if isinstance(value,str)]
        paths = list(args.get('paths') or [])
        folder = args.get('folder')
        if folder:
            folder_path = Path(folder)
            if not folder_path.is_absolute():
                raise ValueError('导入目录必须为绝对路径')
            if any(linked(p) for p in [folder_path,*folder_path.parents]) or not folder_path.is_dir():
                raise ValueError('导入目录必须是真实本地目录，不能是符号链接')
            root = folder_path.resolve()
            for base, dirs, files in os.walk(root, followlinks=False):
                for d in dirs:
                    if linked(Path(base) / d):
                        warnings.append('已跳过符号链接目录：' + str(Path(base) / d))
                dirs[:] = sorted(d for d in dirs if not linked(Path(base) / d))
                for filename in sorted(files):
                    p = Path(base) / filename
                    if p.suffix.lower() == '.pdf':
                        if linked(p):
                            warnings.append('已跳过符号链接 PDF：' + str(p))
                        else:
                            paths.append(str(p))
                if len(paths) > 10000:
                    raise ValueError('每次最多导入 10000 个 PDF，请分批选择')
        candidates.extend({'path': str(p), 'sourceType': 'pdf'} for p in paths)
        if len(candidates) > 10000:
            raise ValueError('每次最多导入 10000 条文献')
        unique, seen = [], set()
        for c in candidates:
            if not isinstance(c, dict):
                raise ValueError('导入候选必须为对象')
            c = dict(c)
            if c.get('path'):
                if not Path(c['path']).is_absolute():
                    raise ValueError('PDF 必须使用绝对路径')
                c['path'] = str(Path(c['path']))
            if c.get('stagedSelected') is True and not self.selected_input(Path(c.get('path') or '')):
                raise ValueError('PDF 导入副本已失效，请重新选择原件')
            key = str(c.get('sourceKey') or c.get('path') or hashlib.sha256(js(c.get('metadata') or {}).encode()).hexdigest())
            if key in seen:
                continue
            seen.add(key)
            c['sourceKey'] = key
            c['sourceType'] = str(c.get('sourceType') or 'pdf')[:80]
            c['metadata'] = c.get('metadata') if isinstance(c.get('metadata'), dict) else {}
            unique.append(c)
        if not unique and not folder:
            raise ValueError('请选择 PDF、目录或文献题录')
        normalized = self.group_zotero_attachments(unique)
        if len(normalized) > 10000:
            raise ValueError('每次最多导入 10000 条文献和附件，请分批选择')
        return normalized, warnings

    def source_document(self, pid, key):
        return self.db.execute("""SELECT d.* FROM documents d JOIN sources s ON s.document_id=d.id
            WHERE s.project_id=? AND s.source_key=?""", (pid,key)).fetchone()

    def group_zotero_attachments(self, candidates):
        groups, result = {}, []
        for candidate in candidates:
            item = candidate.get('zoteroItemKey') if candidate['sourceType'] == 'zotero' else None
            if not item:
                result.append(candidate)
                continue
            groups.setdefault(item, []).append(candidate)
        for key, attachments in groups.items():
            body = [a for a in attachments if a.get('zoteroAttachmentRole') == 'main']
            alternatives = [a for a in attachments if a.get('zoteroAttachmentRole') == 'pdf']
            def readable(a):
                return bool(a.get('path') and a.get('status') != 'missing')
            # An explicitly marked main PDF stays the main attachment when it
            # is offline. A named supplement must not replace it.
            primary = next(iter(sorted(body or alternatives, key=lambda a: not readable(a))), None)
            metadata = attachments[0]['metadata']
            if primary is None:
                result.append({'sourceType':'zotero','sourceKey':key,'metadata':metadata,
                               'status':'metadata_only','sourceLabel':attachments[0]['sourceLabel'],'zoteroMain':True})
            else:
                original_key = primary['sourceKey']
                result.append({**primary,'sourceKey':key,'zoteroMain':True,'zoteroPreviousKey':original_key})
            for extra in attachments:
                if extra is primary:
                    continue
                role = 'si' if extra.get('zoteroAttachmentRole') == 'si' else 'related'
                label = extra.get('attachmentTitle') or extra.get('attachmentName') or 'PDF'
                meta = {k:v for k,v in metadata.items() if k != 'zotero'}
                meta.update(title=metadata['title']+' · '+label,attachmentRole=role,attachmentName=extra.get('attachmentName'))
                result.append({**extra,'metadata':meta,'zoteroParentSource':key})
        return result

    def attachmentCandidate(self, args):
        """Prepare a PDF attachment without touching the source or original catalog."""
        pid = self.project(args.get('projectId'), active=True)['id']
        row = self.db.execute('SELECT * FROM documents WHERE id=? AND project_id=?', (str(args.get('documentId')), pid)).fetchone()
        if not row:
            raise ValueError('题录不存在或不属于此集合')
        source = self.db.execute('SELECT * FROM sources WHERE document_id=? ORDER BY source_key LIMIT 1', (row['id'],)).fetchone()
        if not source:
            raise ValueError('题录没有有效来源')
        path = args.get('path')
        if not isinstance(path, str) or not Path(path).is_absolute() or Path(path).suffix.lower() != '.pdf':
            raise ValueError('请选择本地 PDF 文件')
        role=args.get('role','main')
        if role not in ('main','si'):raise ValueError('附件类型无效')
        target=row
        if role=='si':
            replace_id=args.get('replaceAttachmentId')
            if replace_id:
                target=self.db.execute('SELECT * FROM documents WHERE id=? AND project_id=?',(str(replace_id),pid)).fetchone()
                if not target or json.loads(target['metadata_json']).get('parentDocumentId')!=row['id']:raise ValueError('补充附件不属于此论文')
            else:target=None
        acquisition = args.get('acquisition')
        if isinstance(acquisition, dict) and acquisition.get('kind') == 'institution_browser':
            raise ValueError('请在出版页自行下载后补挂 PDF')
        metadata = json.loads(row['metadata_json'])
        if role == 'si':
            # A supplement has its own identity and acquisition hash. Never
            # inherit the main PDF's verification metadata.
            metadata.pop('pdfAttachment', None)
            metadata.pop('manualPDF', None)
            metadata.update(parentDocumentId=row['id'], attachmentRole='si', title=row['title']+' · SI · '+Path(path).name)
        return {'candidate': {'path': path, 'sourceKey': 'attachment:' + (target['id'] if target else uid('si')), 'attachmentRole':role,'replace':args.get('replace') is True or bool(args.get('replaceAttachmentId')),'parentDocumentId':row['id'] if role=='si' else None,
            'sourceType': ('pmc_open_access' if acquisition.get('provider')=='NLM PubMed Central' else 'verified_open_access') if acquisition else 'pdf_attachment',
            'sourceLabel': str(acquisition.get('provider') or '开放全文')[:100] if acquisition else Path(path).name,
            'metadata': metadata, 'attachTo': target['id'] if target else None, 'acquisition': acquisition,
            'stagedSelected': args.get('stagedSelected') is True}}

    def jobCreate(self, args):
        pid = self.project(args.get('projectId'), active=True)['id']
        if args.get('reindexDocumentId'):
            row = self.db.execute('''SELECT * FROM documents d WHERE id=? AND project_id=? AND managed_path IS NOT NULL
                AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)''', (str(args['reindexDocumentId']),pid)).fetchone()
            if not row:
                raise ValueError('请选择本集合中已有 PDF 的文献')
            candidates = [{'reindexDocumentId':row['id'],'sourceKey':'reindex:'+row['id'],
                'sourceType':'reindex','metadata':{'title':row['title']}}]
            warnings = []
        else:
            candidates, warnings = self.candidate_paths(args)
        jid, date = uid('lj'), now()
        with self.db:
            self.db.execute('INSERT INTO jobs VALUES(?,?,\'queued\',\'queued\',0,?,?,?)', (jid, pid, js(warnings[:200]), date, date))
            self.db.executemany('INSERT INTO job_items VALUES(?,?,?,\'pending\',NULL,NULL)', [(jid, i, js(c)) for i, c in enumerate(candidates)])
        return {'id': jid, 'jobId': jid, 'projectId': pid, 'status': 'queued'}

    def job(self, args):
        r = self.db.execute('SELECT * FROM jobs WHERE id=?', (str(args.get('jobId')),)).fetchone()
        if not r:
            raise ValueError('文献导入任务不存在')
        items = []
        for item in self.db.execute('''SELECT i.*, d.status AS document_status, d.page_count, d.managed_path,
                                             d.metadata_json AS document_metadata
            FROM job_items i LEFT JOIN documents d ON i.document_id=d.id
            WHERE i.job_id=? ORDER BY i.ordinal''', (r['id'],)):
            c = json.loads(item['candidate_json'])
            meta = json.loads(item['document_metadata']) if item['document_metadata'] else {}
            incomplete = c.get('sourceType') in ('pdf','reindex') and not all(meta.get(key) for key in ('title','authors','journal','year','volume'))
            items.append({'path': c.get('path', ''), 'title': c.get('metadata', {}).get('title'), 'status': item['status'], 'error': item['error'], 'documentId': item['document_id'], 'sourceKey': c['sourceKey'],
                          'bibliographicLookup': doi_key(meta.get('doi')) if incomplete else '',
                          'attachmentStatus':item['document_status'] if item['managed_path'] else None,'pageCount':item['page_count']})
        return {'id': r['id'], 'projectId': r['project_id'], 'status': r['status'], 'phase': r['phase'], 'total': len(items), 'completed': sum(i['status'] in ('indexed','partial','needs_ocr','metadata_only','missing','reused') for i in items), 'failed': sum(i['status'] == 'failed' for i in items), 'warnings': (json.loads(r['warnings_json']) + [str(i.get('title') or Path(i.get('path') or '').name or i['sourceKey']) + '：' + (i.get('error') or {'needs_ocr':'没有可提取文本，需要 OCR','missing':'PDF 附件不可用','partial':'部分页面未能解析'}.get(i['status'],'')) for i in items if i['status'] in ('needs_ocr','missing','partial')])[:200], 'canResume': r['status'] in ('cancelled','interrupted','failed','completed_with_errors'), 'items': items, 'updatedAt': r['updated_at']}

    def jobCancel(self, args):
        jid = self.job(args)['id']
        with self.db:
            self.db.execute("UPDATE jobs SET cancel_requested=1,status=CASE WHEN status='queued' THEN 'cancelled' WHEN status='running' THEN 'cancelling' ELSE status END,phase=CASE WHEN status='queued' THEN 'cancelled' ELSE phase END,updated_at=? WHERE id=?", (now(), jid))
        return self.job(args)

    def jobResume(self, args):
        j = self.job(args)
        self.project(j['projectId'], active=True)
        if not j['canResume']:
            raise ValueError('此任务当前不可恢复')
        with self.db:
            self.db.execute("UPDATE job_items SET status='pending',error=NULL WHERE job_id=? AND status IN ('failed','running','cancelled','pending')", (j['id'],))
            self.db.execute("UPDATE jobs SET status='queued',phase='queued',cancel_requested=0,updated_at=? WHERE id=?", (now(), j['id']))
        return self.job(args)

    def recover(self, args):
        # Called once by the owning Node service at startup, never by read workers.
        with self.db:
            self.db.execute("UPDATE jobs SET status='interrupted',phase='interrupted',updated_at=? WHERE status IN ('running','cancelling')", (now(),))
            self.db.execute("UPDATE job_items SET status='pending' WHERE status='running' AND job_id IN (SELECT id FROM jobs WHERE status='interrupted')")
        downloads = self.root / 'downloads'
        if downloads.is_dir() and not linked(downloads) and any(downloads.iterdir()):
            for item in self.db.execute("""SELECT candidate_json FROM job_items WHERE status IN ('indexed','partial','reused')
                    AND json_type(candidate_json,'$.acquisition')='object'"""):
                self.release_download(json.loads(item[0]))
        staged = self.root / 'staged-zotero'
        if staged.is_dir() and not linked(staged):
            retained = set()
            for item in self.db.execute("""SELECT candidate_json,status FROM job_items
                    WHERE json_extract(candidate_json,'$.stagedZotero')=1"""):
                candidate = json.loads(item[0])
                if item[1] in ('indexed','partial','needs_ocr','reused'):
                    self.release_staged_pdf(candidate.get('path'))
                else:
                    retained.add(candidate.get('path'))
            for folder in staged.iterdir():
                if folder.is_dir() and not linked(folder):
                    for file in folder.iterdir():
                        if str(file) not in retained:
                            self.release_staged_pdf(str(file))
        selected = self.root / 'staged-inputs'
        if selected.is_dir() and not linked(selected):
            retained = set()
            for item in self.db.execute("""SELECT candidate_json,status FROM job_items
                    WHERE json_extract(candidate_json,'$.stagedSelected')=1"""):
                source = json.loads(item[0]).get('path')
                if item[1] in ('indexed','partial','needs_ocr','reused'):
                    self.release_selected_input(source)
                else:
                    retained.add(source)
            older_than = time.time() - 86400
            for folder in selected.iterdir():
                if folder.is_dir() and not linked(folder) and folder.stat().st_mtime < older_than:
                    for file in folder.iterdir():
                        if str(file) not in retained:
                            self.release_selected_input(str(file))
        return {'queuedJobIds': [r[0] for r in self.db.execute("SELECT id FROM jobs WHERE status='queued' ORDER BY created_at,id")],
                'searchBackfill':bool(self.db.execute('SELECT 1 FROM gram_backfill').fetchone()),
                'hasPassages':bool(self.db.execute('SELECT 1 FROM chunks LIMIT 1').fetchone())}

    def cancelled(self, jid):
        row = self.db.execute('SELECT cancel_requested FROM jobs WHERE id=?', (jid,)).fetchone()
        return not row or bool(row[0])

    def copy_pdf(self, pid, source, jid, validate=None):
        source = Path(source).absolute()
        if source.suffix.lower() != '.pdf':
            raise ValueError('文献附件必须为 PDF')
        # Reject symlink files and symlink parent traversal before touching bytes.
        for part in [source, *source.parents]:
            if linked(part):
                raise ValueError('不能导入符号链接 PDF 或通过符号链接目录导入')
        before = source.stat()
        if not stat.S_ISREG(before.st_mode) or before.st_size > MAX_PDF_BYTES:
            raise ValueError('PDF 必须是普通文件，且不超过 128 MB')
        folder = self.root / 'projects' / pid / 'files'
        folder.mkdir(parents=True, exist_ok=True)
        temp = folder / ('.import-' + uuid.uuid4().hex)
        digest = hashlib.sha256()
        try:
            fd = os.open(source, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
            with os.fdopen(fd, 'rb') as src, temp.open('xb') as dst:
                opened = os.fstat(src.fileno())
                if (before.st_dev,before.st_ino) != (opened.st_dev,opened.st_ino):
                    raise ValueError('导入时源文件发生变化，请重试')
                copied = 0
                while True:
                    if self.cancelled(jid):
                        raise InterruptedError('已取消文献导入')
                    block = src.read(1024 * 1024)
                    if not block:
                        break
                    copied += len(block)
                    if copied > MAX_PDF_BYTES:
                        raise ValueError('导入时 PDF 超过 128 MB 上限，请确认源文件已停止写入')
                    digest.update(block)
                    dst.write(block)
                dst.flush()
                os.fsync(dst.fileno())
            after = source.stat()
            if (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns) != (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns):
                raise ValueError('导入时源文件发生变化，请重试')
            sha = digest.hexdigest()
            if validate:
                validate(sha, temp)
            if self.cancelled(jid):
                raise InterruptedError('已取消文献导入')
            managed = folder / (sha + '.pdf')
            if managed.exists():
                # Do not trust external edits to managed immutable revisions.
                if file_sha256(managed) != sha:
                    raise ValueError('库内 PDF 副本校验失败，原始文件未改动')
            else:
                os.replace(temp, managed)
                managed.chmod(0o444)
            return sha, str(managed.relative_to(self.root))
        finally:
            if temp.exists():
                temp.unlink()  # Only the temporary file created by this operation.

    def parse_pdf(self, file, jid):
        pages, warnings = [], []
        pdf = {}
        for row in extract_pages(file, lambda: self.cancelled(jid)):
            if row['kind'] == 'metadata':
                pdf = row
            else:
                pages.append(row)
                if row.get('error'):
                    warnings.append('第 %d 页：%s' % (row['page'], row['error']))
        has_text = any(row['text'].strip() for row in pages)
        parse_errors = bool(warnings)
        empty = [row['page'] for row in pages if row['status'] == 'needs_ocr']
        if has_text and empty:
            warnings.append('以下页没有可提取文本（可能为空白或扫描页，未执行 OCR）：' + ', '.join(map(str, empty[:100])))
        if has_text:
            status = 'partial' if warnings else 'indexed'
        else:
            status = 'failed' if parse_errors else 'needs_ocr' if empty else 'metadata_only'
        return pdf, pages, warnings, status

    def attached_citation(self, pid, c, metadata):
        """A bibliographic refresh must not detach an already indexed PDF."""
        previous = self.db.execute('''SELECT d.* FROM documents d JOIN sources s ON s.document_id=d.id
            WHERE s.project_id=? AND s.source_key=? AND d.managed_path IS NOT NULL''', (pid,c['sourceKey'])).fetchone()
        if previous:
            saved = json.loads(previous['metadata_json'])
            old, new = doi_key(saved.get('doi')), doi_key(metadata.get('doi'))
            if (old and old == new) or (not (old and new) and text_key(saved.get('title')) == text_key(metadata.get('title'))):
                return previous
        doi = doi_key(metadata.get('doi'))
        if not doi:
            return None
        rows = self.db.execute('''SELECT d.* FROM documents d WHERE d.project_id=? AND d.managed_path IS NOT NULL
            AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)
            AND lower(json_extract(d.metadata_json,'$.doi'))=? LIMIT 2''', (pid,doi)).fetchall()
        return rows[0] if len(rows) == 1 else None

    def store_candidate(self, pid, c, jid):
        reindex = c.get('reindexDocumentId')
        if reindex:
            row = self.db.execute('SELECT * FROM documents WHERE id=? AND project_id=?',(reindex,pid)).fetchone()
            if not row or not row['managed_path']:
                raise ValueError('需要重建索引的 PDF 已不可用')
            target = (self.root / row['managed_path']).resolve()
            if not target.is_relative_to(self.root) or not target.is_file():
                raise ValueError('受管 PDF 副本不存在')
            if file_sha256(target)!=row['sha256']:
                raise ValueError('受管 PDF 副本校验失败，旧索引保持不变')
            c = {**c,'path':str(target),'metadata':json.loads(row['metadata_json'])}
        metadata = dict(c.get('metadata') or {})
        zoned = c['sourceType'] == 'zotero' and (c.get('zoteroMain') or c.get('zoteroParentSource'))
        zotero_parent = None
        if zoned and c.get('zoteroParentSource'):
            zotero_parent = self.source_document(pid,c['zoteroParentSource'])
            if not zotero_parent:
                raise ValueError('请先导入此 Zotero 条目的正文题录')
            metadata['parentDocumentId'] = zotero_parent['id']
        previous_zotero = self.source_document(pid,c['sourceKey']) if zoned else None
        if previous_zotero is None and zoned and c.get('zoteroPreviousKey'):
            previous_zotero = self.source_document(pid,c['zoteroPreviousKey'])
        if previous_zotero and previous_zotero['id'] == metadata.get('parentDocumentId'):
            previous_zotero = None
        if zoned and previous_zotero:
            if c.get('path'):
                c = {**c,'attachTo':previous_zotero['id'],'replace':bool(previous_zotero['managed_path'])}
            else:
                with self.db:
                    self.refresh_zotero_metadata(previous_zotero,metadata)
                    self.link_source(pid,c,previous_zotero['id'],keep_path=True)
                    if not previous_zotero['managed_path']:
                        self.db.execute('UPDATE documents SET status=?,error=? WHERE id=?',
                                        (c.get('status','metadata_only'),c.get('error'),previous_zotero['id']))
                return previous_zotero['id'], 'reused' if previous_zotero['managed_path'] else c.get('status','metadata_only')
        title = row['title'] if reindex else normalized_text(metadata.get('title') or Path(c.get('path') or '未命名文献').stem)[:1000]
        path = c.get('path')
        # Old staged candidates may still be present in the durable import queue.
        if c.get('sourceType') == 'institution_subscription' or (c.get('acquisition') or {}).get('kind') == 'institution_browser':
            raise ValueError('请在出版页自行下载后补挂 PDF')
        requested_status = c.get('status')
        if path and not Path(path).exists() and requested_status != 'missing':
            raise ValueError('PDF 源文件不存在；原库记录保持不变')
        managed, page_rows, warnings = None, [], []
        attachment = None
        parsed = None
        if c.get('attachTo'):
            attachment = self.db.execute('SELECT * FROM documents WHERE id=? AND project_id=?', (str(c['attachTo']),pid)).fetchone()
            if not attachment or not path:
                raise ValueError('附件目标或 PDF 无效')
            if zoned:
                metadata = self.merged_zotero_metadata(attachment,metadata)
            else:
                metadata = json.loads(attachment['metadata_json'])
                title = attachment['title']

        si_parent = None
        if c.get('attachmentRole') == 'si':
            si_parent = self.db.execute('SELECT * FROM documents WHERE id=? AND project_id=?', (c.get('parentDocumentId'),pid)).fetchone()
            if not si_parent or json.loads(si_parent['metadata_json']).get('parentDocumentId'):
                raise ValueError('补充材料的正文题录无效')

        def validate_attachment(sha, file):
            nonlocal parsed
            if attachment and attachment['managed_path'] and not c.get('replace'):
                if attachment['sha256'] != sha:
                    raise ValueError('该题录已有全文，现有附件未覆盖')
                return
            existing = self.db.execute('SELECT id FROM documents WHERE project_id=? AND sha256=?', (pid,sha)).fetchone()
            if existing and attachment and existing['id']!=attachment['id']:
                raise ValueError('同一 PDF 已在此集合中入库。请使用已入库全文，或选择不同文件')
            acquisition = c.get('acquisition')
            if acquisition and (acquisition.get('sha256') != sha or doi_key(acquisition.get('doi')) != doi_key(metadata.get('doi'))):
                raise ValueError('下载的 PDF 或题录标识发生变化，请重新获取')
            parsed = self.parse_pdf(file, jid)
            pdf, pages, _, status = parsed
            if status not in ('indexed','partial'):
                raise ValueError('PDF 无法提取可检索正文，题录仍保留，可以换一份文件重试')
            front = pages[0].get('rawText') if pages else ''
            if si_parent:
                parent_citation = {**json.loads(si_parent['metadata_json']), 'title': si_parent['title']}
                matched = verify_attachment(parent_citation, pdf, front, supplementary=True) if acquisition else ['user_selected_si']
            else:
                matched = verify_attachment(metadata, pdf, front)
            roles = {'main','introduction','methods','results','discussion','conclusion'}
            has_sections = any(block.get('sectionRole') in roles for page in pages for block in page.get('blocks',[]))
            if metadata.get('attachmentRole')!='si' and not has_sections and sum(len(page['text']) >= 250 for page in pages) < 2:
                raise ValueError('无法确认文件含论文正文，题录仍保留。请提供全文 PDF')
            metadata['pdfAttachment'] = {'identity':matched, **({'acquisition':acquisition} if acquisition else {})}
            metadata.pop('evidenceStatus', None)
            metadata.pop('manualPDF', None)

        status = 'missing' if requested_status == 'missing' else 'metadata_only'
        if reindex:
            sha, managed = row['sha256'],row['managed_path']
        elif path and Path(path).exists():
            sha, managed = self.copy_pdf(pid, path, jid, validate_attachment if not zoned and (attachment or si_parent) else None)
            if attachment and attachment['managed_path'] and attachment['sha256']==sha:
                if zoned:
                    with self.db:
                        self.refresh_zotero_metadata(attachment,metadata)
                        self.link_source(pid,c,attachment['id'])
                return attachment['id'], 'reused'
        else:
            if c['sourceType'] == 'reference_trail':
                matches = self.referenceMatches({'projectId':pid,'dois':[metadata.get('doi')]})['items']
                if matches:
                    return matches[0]['documentId'], 'reused'
            previous = None if zoned else self.attached_citation(pid, c, metadata)
            if not previous and c['sourceType'] in ('crossref','europepmc') and doi_key(metadata.get('doi')):
                # Retrieval timestamps and provider changes do not create a new
                # title record or discard its pending attachment state.
                previous = self.db.execute("""SELECT d.* FROM documents d
                    WHERE d.project_id=? AND d.managed_path IS NULL
                    AND lower(json_extract(d.metadata_json,'$.doi'))=?
                    AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id
                        AND s.source_type IN ('crossref','europepmc'))
                    ORDER BY d.created_at,d.id LIMIT 1""", (pid,doi_key(metadata.get('doi')))).fetchone()
            if previous:
                with self.db:
                    # Keep the original source link and attachment provenance.
                    if not self.db.execute('SELECT 1 FROM sources WHERE project_id=? AND source_key=? AND document_id=?', (pid,c['sourceKey'],previous['id'])).fetchone():
                        self.link_source(pid,c,previous['id'])
                return previous['id'], 'reused'
            sha = 'metadata:' + hashlib.sha256(js({'sourceKey': c['sourceKey'], 'metadata': metadata, 'status': status}).encode()).hexdigest()
        existing = self.db.execute('SELECT * FROM documents WHERE project_id=? AND sha256=?', (pid, sha)).fetchone()

        if zoned and existing and attachment and existing['id'] != attachment['id']:
            raise ValueError('此 Zotero PDF 已在其他题录中入库，未覆盖现有文献')
        if zoned and existing and zotero_parent and existing['id'] == zotero_parent['id']:
            return existing['id'], 'reused'
        if zoned and existing:
            old_parent = json.loads(existing['metadata_json']).get('parentDocumentId')
            same_source = self.source_document(pid,c['sourceKey'])
            if old_parent != metadata.get('parentDocumentId') and not (same_source and same_source['id'] == existing['id']):
                raise ValueError('此 Zotero PDF 已在其他题录中入库，未更改其所属文献')
        if existing and c.get('attachmentRole')=='si' and json.loads(existing['metadata_json']).get('parentDocumentId')!=c.get('parentDocumentId'):raise ValueError('该 PDF 已作为其他正文或附件入库，请核对后选择')
        if not reindex and existing and existing['status'] not in ('failed',) and (not managed or existing['parser']==PARSER):
            with self.db:
                if zoned:
                    self.refresh_zotero_metadata(existing,metadata)
                self.link_source(pid, c, existing['id'])
            return existing['id'], 'reused'
        did = attachment['id'] if attachment else existing['id'] if existing else uid('ld')
        count = 0
        if managed:
            pdf, page_rows, warnings, status = parsed or self.parse_pdf(self.root / managed, jid)
            count = pdf['pageCount']
            if not reindex and not metadata.get('title') and pdf['title']:
                title = metadata['title'] = pdf['title'][:1000]
            if not metadata.get('parentDocumentId'):
                for key, value in pdf.get('bibliography',{}).items():
                    if key!='title' and not metadata.get(key):
                        metadata[key]=value
        if self.cancelled(jid):
            raise InterruptedError('已取消文献导入')
        if existing and existing['status'] in ('indexed','partial') and status not in ('indexed','partial'):
            raise ValueError('新解析版本未能取得正文；旧索引与引用保持不变')
        date = now()
        revision=uid('li') if managed else None
        outline=section_outline(page_rows)
        quality=list(dict.fromkeys(w for page in page_rows for w in page.get('qualityWarnings',[])))
        with self.db:
            if attachment or reindex:
                self.db.execute('BEGIN IMMEDIATE')
            if reindex:
                current = self.db.execute('SELECT sha256,active_revision FROM documents WHERE id=? AND project_id=?',(did,pid)).fetchone()
                if not current or current['sha256']!=sha or current['active_revision']!=row['active_revision']:
                    raise ValueError('文献索引已改变，请刷新后重试')
                self.project(pid,active=True)
                if self.cancelled(jid):
                    raise InterruptedError('已取消文献导入')
            if attachment:
                for old_index in self.db.execute('SELECT id,metadata_json FROM index_revisions WHERE document_id=?',(did,)).fetchall():
                    old_meta=json.loads(old_index['metadata_json'])
                    if not old_meta.get('sha256'):
                        old_meta.update(sha256=attachment['sha256'],managedPath=attachment['managed_path'],pageCount=attachment['page_count'])
                        self.db.execute('UPDATE index_revisions SET metadata_json=? WHERE id=?',(js(old_meta),old_index['id']))
                current = self.db.execute('SELECT sha256,managed_path FROM documents WHERE id=? AND project_id=?', (did,pid)).fetchone()
                if not current or current['sha256'] != attachment['sha256'] or (current['managed_path'] and not c.get('replace')):
                    raise ValueError('题录附件状态已改变，请刷新后重试')
                if self.cancelled(jid):
                    raise InterruptedError('已取消文献导入')
            self.db.execute('INSERT INTO documents(id,project_id,sha256,managed_path,title,metadata_json,status,page_count,parser,error,created_at,updated_at,active_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sha256=excluded.sha256,managed_path=excluded.managed_path,title=excluded.title,metadata_json=excluded.metadata_json,status=excluded.status,page_count=excluded.page_count,parser=excluded.parser,error=excluded.error,updated_at=excluded.updated_at,active_revision=excluded.active_revision', (did,pid,sha,managed,title,js(metadata),status,count,PARSER if managed else None,'; '.join(warnings)[:2000] or c.get('error'),date,date,revision))
            if revision:
                self.db.execute('INSERT INTO index_revisions VALUES(?,?,?,?,?)',(revision,did,PARSER,js({'outline':outline,'qualityWarnings':quality,'sha256':sha,'managedPath':managed,'pageCount':count}),date))
            for page in page_rows:
                page_meta={k:v for k,v in page.items() if k not in ('kind','page','pageLabel','text','rawText','status','error')}
                self.db.execute('INSERT INTO revision_pages VALUES(?,?,?,?,?,?,?,?)',(revision,page['page'],page['pageLabel'],page['text'],page.get('rawText',page['text']),page['status'],page.get('error'),js(page_meta)))
                for chunk in structured_chunks(page):
                    cid=f'{did}:{revision}:p{page["page"]}:c{chunk["ordinal"]}'
                    self.db.execute('INSERT INTO chunks(id,project_id,document_id,page,ordinal,start_offset,end_offset,text,revision_id,section_title,section_role,block_type,quality_json,raw_ranges_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(cid,pid,did,page['page'],chunk['ordinal'],chunk['startOffset'],chunk['endOffset'],chunk['text'],revision,chunk.get('sectionTitle'),chunk.get('sectionRole','other'),chunk.get('blockType','text'),js(chunk.get('qualityWarnings',[])),js(chunk.get('rawRanges',[]))))
                    # Title is not duplicated into every chunk, which otherwise
                    # drowns out body relevance for all chunks of the same paper.
                    tokens=search_tokens((chunk.get('sectionTitle') or '')+' '+chunk.get('sectionRole','other')+' '+chunk['text'])
                    posting = self.db.execute('INSERT INTO chunk_fts VALUES(?,?,?,?)',(cid,pid,did,tokens))
                    self.db.execute('INSERT INTO chunk_grams(rowid,terms) VALUES(?,?)',
                                    (posting.lastrowid,' '.join(indexed_features(chunk['text']))))
            previous = self.db.execute('SELECT document_id FROM sources WHERE project_id=? AND source_key=?', (pid,c['sourceKey'])).fetchone()
            if not reindex and (status != 'failed' or not previous):
                self.link_source(pid,c,did)
            self.db.execute('UPDATE projects SET updated_at=? WHERE id=?', (date,pid))
        return did, status

    def merged_zotero_metadata(self, row, current):
        old = json.loads(row['metadata_json'])
        metadata = {**old, **current}
        for key in ('folders','tags'):
            metadata[key] = list(dict.fromkeys((old.get(key) or []) + (current.get(key) or [])))
        if not current.get('parentDocumentId'):
            metadata.pop('parentDocumentId',None)
            metadata['attachmentRole'] = 'main'
        return metadata

    def refresh_zotero_metadata(self, row, current):
        metadata = self.merged_zotero_metadata(row,current)
        title = normalized_text(metadata.get('title') or row['title'])[:1000]
        self.db.execute('UPDATE documents SET title=?,metadata_json=?,updated_at=? WHERE id=?',
                        (title,js(metadata),now(),row['id']))

    def link_source(self, pid, c, did, keep_path=False):
        if keep_path and self.source_document(pid,c['sourceKey']):
            return
        self.db.execute('INSERT INTO sources VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,source_key) DO UPDATE SET path=excluded.path,source_type=excluded.source_type,source_label=excluded.source_label,document_id=excluded.document_id,updated_at=excluded.updated_at', (pid,c['sourceKey'],c.get('path'),c.get('sourceType','pdf'),c.get('sourceLabel') or Path(c.get('path') or '').name,did,now()))

    def jobRun(self, args):
        j = self.job(args)
        if j['status'] != 'queued':
            return j
        self.project(j['projectId'], active=True)
        with self.db:
            claimed = self.db.execute("UPDATE jobs SET status='running',phase='indexing',updated_at=? WHERE id=? AND status='queued'", (now(),j['id'])).rowcount
        if not claimed:
            return self.job(args)
        rows = self.db.execute("SELECT * FROM job_items WHERE job_id=? AND status='pending' ORDER BY ordinal", (j['id'],)).fetchall()
        for item in rows:
            if self.cancelled(j['id']):
                break
            with self.db:
                self.db.execute("UPDATE job_items SET status='running' WHERE job_id=? AND ordinal=?", (j['id'],item['ordinal']))
            did, error = None, None
            candidate = json.loads(item['candidate_json'])
            try:
                did, status = self.store_candidate(j['projectId'], candidate, j['id'])
                if status in ('failed','partial','missing'):
                    error = self.db.execute('SELECT error FROM documents WHERE id=?',(did,)).fetchone()[0]
            except InterruptedError:
                status = 'pending'
            except Exception as exc:
                status, error = 'failed', str(exc)[:1000]
                if candidate.get('zoteroMain') and candidate.get('path') and not self.source_document(j['projectId'],candidate['sourceKey']):
                    # Keep the bibliographic parent available to its SI even
                    # when the main file disappeared after the preview.
                    try:
                        did, status = self.store_candidate(j['projectId'],{**candidate,'path':None,'status':'missing','error':error},j['id'])
                    except InterruptedError:
                        status = 'pending'
                    except Exception:
                        status = 'failed'
            with self.db:
                self.db.execute('UPDATE job_items SET status=?,error=?,document_id=? WHERE job_id=? AND ordinal=?', (status,error,did,j['id'],item['ordinal']))
                self.db.execute('UPDATE jobs SET updated_at=? WHERE id=?', (now(),j['id']))
            if candidate.get('acquisition') and status in ('indexed','partial','reused'):
                self.release_download(candidate)
            if candidate.get('stagedZotero') and status in ('indexed','partial','needs_ocr','reused'):
                self.release_staged_pdf(candidate.get('path'))
            if candidate.get('stagedSelected') and status in ('indexed','partial','needs_ocr','reused'):
                self.release_selected_input(candidate.get('path'))
        stats = self.job(args)
        status = 'cancelled' if self.cancelled(j['id']) else ('interrupted' if any(i['status'] in ('pending','running') for i in stats['items']) else ('completed_with_errors' if stats['failed'] else 'completed'))
        with self.db:
            self.db.execute('UPDATE jobs SET status=?,phase=?,updated_at=? WHERE id=?', (status,status,now(),j['id']))
        return self.job(args)

    def release_download(self, candidate):
        sha = str(candidate['acquisition'].get('sha256') or '')
        file = Path(candidate.get('path') or '')
        owned = file.parent.name.startswith(('pmc-', 'open-')) and file.name == sha + '.pdf'
        if (file.parent.parent != self.root / 'downloads' or not owned or
                len(sha) != 64 or linked(file.parent.parent) or
                linked(file.parent) or linked(file)):
            return
        try:
            file.unlink(missing_ok=True)
            file.parent.rmdir()
        except OSError:
            pass  # The managed PDF and durable index already exist.

    def release_staged_pdf(self, value):
        file = Path(value or '')
        if (file.parent.parent != self.root / 'staged-zotero' or
            not re.fullmatch(r'[a-fA-F0-9-]{36}',file.parent.name) or
            not re.fullmatch(r'[a-f0-9]{64}\.pdf',file.name) or
            any(linked(part) for part in (file.parent.parent,file.parent,file))):
            return
        try:
            file.unlink(missing_ok=True)
            file.parent.rmdir()
        except OSError:
            pass

    def selected_input(self, file):
        return (file.parent.parent == self.root / 'staged-inputs' and file.suffix.lower() == '.pdf'
                and bool(re.fullmatch(r'[a-fA-F0-9-]{36}',file.parent.name))
                and not any(linked(part) for part in (file.parent.parent,file.parent,file)))

    def release_selected_input(self, value):
        file = Path(value or '')
        if self.selected_input(file):
            try:
                file.unlink(missing_ok=True)
                file.parent.rmdir()
            except OSError:
                pass

    def jobInterrupted(self, args):
        with self.db:
            self.db.execute("UPDATE jobs SET status=CASE WHEN cancel_requested=1 THEN 'cancelled' ELSE 'interrupted' END,phase='interrupted',updated_at=? WHERE id=? AND status IN ('running','cancelling','queued')", (now(),str(args.get('jobId'))))
            self.db.execute("UPDATE job_items SET status='pending',error=? WHERE job_id=? AND status='running'", (str(args.get('error') or '进程已中断，可恢复')[:1000],str(args.get('jobId'))))
        return self.job(args)

    def document(self, row, revision=None):
        m = json.loads(row['metadata_json'])
        index=self.db.execute('SELECT * FROM index_revisions WHERE id=? AND document_id=?',(revision or row['active_revision'],row['id'])).fetchone()
        index_meta=json.loads(index['metadata_json']) if index else {}
        source = self.db.execute('SELECT * FROM sources WHERE document_id=? ORDER BY source_key LIMIT 1', (row['id'],)).fetchone()
        bibliography = {key:m[key] for key in ('volume','issue','pages','articleNumber','publisher','issn') if m.get(key)}
        return {'id':row['id'],'projectId':row['project_id'],'title':bibliographic_text(row['title']),'authors':m.get('authors',[]),'journal':m.get('journal',m.get('publicationTitle','')),'affiliations':m.get('affiliations',[]),'folders':m.get('folders',[]),'parentDocumentId':m.get('parentDocumentId'),'attachmentRole':m.get('attachmentRole','main'),'year':m.get('year'),'doi':m.get('doi'),'abstract':m.get('abstract'),'status':row['status'],'pageCount':row['page_count'],'sourceType':source['source_type'] if source else 'revision','sourceLabel':source['source_label'] if source else '历史版本','updatedAt':row['updated_at'],'error':row['error'],'sha256':row['sha256'],'parser':index['parser'] if index else row['parser'],'indexRevision':index['id'] if index else None,'outline':literature_tables.outline(index_meta.get('outline',[])),'qualityWarnings':index_meta.get('qualityWarnings',[]),'pdfAttachment':m.get('pdfAttachment'),'manualPDF':None if row['managed_path'] else m.get('manualPDF'),**bibliography}

    def markManualPDF(self, args):
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            pid = self.project(args.get('projectId'), active=True)['id']
            row = self.db.execute('SELECT * FROM documents WHERE project_id=? AND id=?',
                                  (pid,str(args.get('documentId')))).fetchone()
            if not row:
                raise ValueError('题录不存在或不属于此集合')
            if row['managed_path']:
                return {'marked':False}
            metadata = json.loads(row['metadata_json'])
            if not metadata.get('manualPDF'):
                metadata['manualPDF'] = {'reason':str(args.get('reason') or '')[:300], 'markedAt':now()}
                self.db.execute('UPDATE documents SET metadata_json=?,updated_at=? WHERE id=?',
                                (js(metadata),now(),row['id']))
            return {'marked':True}

    def folders(self,args):
        pid=self.project(args.get('projectId'),active=not args.get('includeArchived',False))['id']
        paths=set()
        for row in self.db.execute('SELECT metadata_json FROM documents WHERE project_id=?',(pid,)):
            for path in json.loads(row['metadata_json']).get('folders',[]):
                parts=path.split('/')
                for i in range(1,len(parts)+1):paths.add('/'.join(parts[:i]))
        return {'folders':sorted(paths)}

    def updateMetadata(self,args):
        from literature_organization import update
        return update(self,args)

    def documents(self, args):
        pid = self.project(args.get('projectId'))['id']
        offset, limit = max(0,int(args.get('offset') or 0)), min(200,max(1,int(args.get('limit') or 50)))
        query = normalized_text(args.get('query'))
        where, values = 'd.project_id=? AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)', [pid]
        if not args.get('includeAttachments'):
            where += " AND json_extract(d.metadata_json,'$.parentDocumentId') IS NULL"
        if args.get('folder'):
            where += " AND EXISTS(SELECT 1 FROM json_each(d.metadata_json,'$.folders') f WHERE f.value=? OR f.value LIKE ? ESCAPE '\\')"
            folder=str(args['folder']);values += [folder,folder.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'/%']
        if query:
            where += " AND (d.title LIKE ? ESCAPE '\\' OR d.metadata_json LIKE ? ESCAPE '\\')"
            like = '%' + query.replace('\\','\\\\').replace('%','\\%').replace('_','\\_') + '%'
            values += [like,like]
        from literature_analytics import document_filter
        condition, parameters = document_filter(self,args)
        where += condition
        values += parameters
        total = self.db.execute('SELECT count(*) FROM documents d WHERE ' + where, values).fetchone()[0]
        rows = self.db.execute('SELECT d.* FROM documents d WHERE ' + where + ' ORDER BY d.updated_at DESC,d.id LIMIT ? OFFSET ?', values+[limit,offset]).fetchall()
        from literature_map import journal_key, metrics
        items = [self.document(row) for row in rows]
        values = metrics(self) if items else {}
        for item in items:
            metric = values.get(journal_key(item.get('journal') or ''))
            if metric:
                item['impactFactor'] = metric
        return {'items':items,'total':total,'nextOffset':offset+limit if offset+limit < total else None}

    def analytics(self, args):
        from literature_analytics import analytics
        return analytics(self, args)

    def paperRelations(self, args):
        from literature_analytics import paper_relations
        return paper_relations(self, args)

    def collectionMap(self, args):
        from literature_analytics import paper_relations
        return paper_relations(self, {'projectId': args.get('projectId')}, full=True)

    def journalImpactFactor(self, args):
        from literature_map import set_metric
        return set_metric(self, args)

    def paperReferences(self, args):
        from literature_analytics import paper_references
        return paper_references(self, args)

    def referenceMatches(self, args):
        from literature_analytics import reference_matches
        return reference_matches(self, args)

    def missingFullText(self, args):
        self.project(args.get('projectId'), active=True)
        from literature_analytics import missing_full_text
        return missing_full_text(self, args)

    def batchAttachments(self, args):
        """Read current local attachments and related index jobs without reading PDF contents."""
        pid = self.project(args.get('projectId'))['id']
        document_ids = args.get('documentIds')
        job_ids = args.get('jobIds')
        for ids in (document_ids, job_ids):
            if not isinstance(ids,list) or any(not isinstance(value,str) for value in ids):
                raise ValueError('全文队列的题录或任务标识无效')
        documents = []
        with self.db:
            self.db.execute('BEGIN')
            for row in self.db.execute("""SELECT id,title,status,page_count,managed_path,
                json_extract(metadata_json,'$.doi') AS doi,
                json_extract(metadata_json,'$.pdfAttachment.acquisition.license') AS license
                FROM documents d WHERE project_id=? AND id IN (SELECT value FROM json_each(?))
                AND managed_path IS NOT NULL AND status IN ('indexed','partial','needs_ocr')
                AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)""", (pid,js(document_ids))):
                file = (self.root / row['managed_path']).resolve()
                if file.is_relative_to(self.root) and file.is_file():
                    documents.append({'documentId':row['id'],'title':bibliographic_text(row['title']),
                                      'status':row['status'],'doi':row['doi'],'pageCount':row['page_count'],
                                      'license':row['license']})
            jobs = [dict(row) for row in self.db.execute("""SELECT j.id,j.status,i.error,
                json_extract(i.candidate_json,'$.attachTo') AS documentId
                FROM jobs j JOIN job_items i ON i.job_id=j.id
                WHERE j.project_id=? AND j.id IN (SELECT value FROM json_each(?))
                AND json_type(i.candidate_json,'$.attachTo')='text'""", (pid,js(job_ids)))]
        return {'documents':documents,'jobs':jobs}

    def search(self, args):
        # Candidate selection, chunk text, page windows and the migration
        # cursor must all refer to the same committed index snapshot.
        if self.db.in_transaction:
            return self._search(args)
        with self.db:
            self.db.execute('BEGIN')
            return self._search(args)

    def _search(self, args):
        reader = args.get('readerEvidence') is True
        revision = args.get('indexRevision') if reader else None
        if reader and (not args.get('documentId') or not revision):
            raise ValueError('请指定要阅读的文献及其索引版本')
        pid = self.project(args.get('projectId'), active=not reader)['id']
        queries = args.get('queries') or [args.get('query') or '']
        if not isinstance(queries,list):
            raise ValueError('queries 必须为查询字符串数组')
        queries = list(dict.fromkeys(str(q)[:300] for q in queries))[:8]
        exact = {query: pattern for query in queries if (pattern := identifier_pattern(query))}
        expanded = [query for query in queries if query not in exact]
        retrieval = args.get('retrieval','lexical')
        if retrieval not in ('lexical','hybrid'):
            raise ValueError('未知文献检索方式')
        limit = min(50,max(1,int(args.get('limit') or 8)))
        distinct_pages = args.get('distinctPages', False)
        if not isinstance(distinct_pages, bool):
            raise ValueError('文献检索页码去重选项无效')
        document = args.get('documentId')
        if document is not None and (not isinstance(document,str) or not self.db.execute(
                'SELECT 1 FROM documents WHERE id=? AND project_id=?',(document,pid)).fetchone()):
            raise ValueError('该文献不属于此项目或不存在')
        reader_sha = None
        if reader:
            if not self.db.execute('SELECT 1 FROM index_revisions WHERE id=? AND document_id=?',(revision,document)).fetchone():
                raise ValueError('文献版本不属于当前阅读来源')
            pinned = self.source({'projectId':pid,'documentId':document,'indexRevision':revision,'includeArchived':True})
            reader_sha = pinned['document']['sha256']
        merged, legacy_ranges, pages = {}, {}, {}
        older = not reader and self.db.execute('''SELECT 1 FROM documents WHERE project_id=? AND active_revision IS NOT NULL
            AND parser IS NOT ? AND (? IS NULL OR id=?) LIMIT 1''',(pid,PARSER,document,document)).fetchone()
        lexical_limit=max(50,limit*8)
        def eligible(row):
            if reader or row['parser'] == PARSER:
                return True
            key = row['revision_id'], row['page']
            if key not in legacy_ranges:
                legacy_ranges[key] = self.reference_ranges(*key, legacy=True)
            return not any(row['start_offset'] < end and row['end_offset'] > start for start,end in legacy_ranges[key])
        for query in queries:
            literal = exact.get(query)
            tokens = search_tokens(query).split() if literal else query_tokens(query)
            if not tokens:
                continue
            match = '"' + ' '.join(tokens) + '"' if literal else ' OR '.join('"' + t.replace('"','""') + '"' for t in tokens)
            rows = self.db.execute('''SELECT f.chunk_id,c.document_id,c.page,c.revision_id,c.start_offset,c.end_offset,c.text,d.parser,bm25(chunk_fts) AS rank
                FROM chunk_fts f JOIN documents d ON d.id=f.document_id JOIN chunks c ON c.id=f.chunk_id
                WHERE chunk_fts MATCH ? AND f.project_id=? AND c.revision_id=COALESCE(?,d.active_revision) AND (? OR c.section_role!='references' OR d.parser IS NOT ?)
                AND (? IS NULL OR d.id=?)
                AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)
                ORDER BY rank,d.sha256,c.page,c.ordinal LIMIT ?''', (match,pid,revision,reader,PARSER,document,document,-1 if older else lexical_limit))
            rank = 0
            for row in rows:
                if not eligible(row) or literal and not literal.search(normalized_text(row['text']).casefold()):
                    continue
                rank += 1
                pages[row['chunk_id']] = (row['document_id'], row['page'])
                merged[row['chunk_id']] = merged.get(row['chunk_id'],0) + 1/(60+rank)
                if rank == lexical_limit:
                    break
        method = 'fts5_rrf'
        sparse = []
        sparse_status = 'not_requested'
        semantic, semantic_status, semantic_searched = [], 'not_requested', False
        if retrieval == 'hybrid' and expanded:
            columns = 'c.id,c.document_id,c.text,c.page,c.revision_id,c.start_offset,c.end_offset,d.parser'
            filters = ''' JOIN documents d ON d.id=c.document_id
                WHERE c.project_id=? AND c.revision_id=COALESCE(?,d.active_revision)
                AND (? OR c.section_role!='references' OR d.parser IS NOT ?) AND (? IS NULL OR d.id=?)
                AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)'''
            scope = ' JOIN chunks c ON c.id=f.chunk_id' + filters
            params = (pid,revision,reader,PARSER,document,document)
            candidates = {}
            candidate_limit = max(96,limit*5)
            for query in expanded:
                match = ' OR '.join('"'+term+'"' for term in indexed_features(query))
                if not match:
                    continue
                rows = self.db.execute('SELECT '+columns+' FROM chunk_grams JOIN chunk_fts f ON f.rowid=chunk_grams.rowid'
                    +scope+' AND chunk_grams MATCH ? ORDER BY chunk_grams.rank,d.sha256,c.page,c.ordinal LIMIT ?',
                    (*params,match,-1 if older else candidate_limit))
                kept = 0
                for row in rows:
                    if eligible(row):
                        candidates[row['id']] = row['text']
                        kept += 1
                        if kept == candidate_limit:
                            break
            pending = self.db.execute('SELECT through,last FROM gram_backfill').fetchone()
            def passages():
                yield from candidates.items()
                if pending:
                    rows = self.db.execute('SELECT '+columns+' FROM chunk_fts f'+scope+
                        ' AND f.rowid>? AND f.rowid<=? ORDER BY f.rowid',(*params,*pending))
                    for row in rows:
                        if eligible(row):
                            yield row['id'],row['text']
            method, sparse_status = 'fts5_chargram_rrf', 'searched'
            sparse = [key for key,_ in rank_sparse(expanded,passages,max(12,limit*3))]
            semantic,semantic_status,semantic_searched = literature_semantic.rank(
                self.db,expanded,filters,params,eligible,set(merged).union(sparse),max(12,limit*3))
            if semantic_searched:
                method='fts5_chargram_sentence_rrf'
            pages.update((r[0],(r[1],r[2])) for r in self.db.execute(
                'SELECT id,document_id,page FROM chunks WHERE id IN (SELECT value FROM json_each(?))',(js(sparse+semantic),)))
        lexical = sorted(merged,key=merged.get,reverse=True)
        if not sparse and not semantic and not distinct_pages:
            ranked = [(key,merged[key]) for key in lexical[:limit]]
        else:
            ranked = fuse_rankings(lexical,sparse,pages,distinct_pages,limit,semantic)
        result = []
        for cid, score in ranked:
            row = self.db.execute('SELECT c.*,d.title,d.sha256,d.metadata_json,p.label,i.parser FROM chunks c JOIN documents d ON d.id=c.document_id JOIN revision_pages p ON p.revision_id=c.revision_id AND p.page=c.page JOIN index_revisions i ON i.id=c.revision_id WHERE c.id=? AND c.project_id=?', (cid,pid)).fetchone()
            metadata = json.loads(row['metadata_json'])
            legacy = row['parser']!=PARSER
            supplements = self.supplements(row['revision_id'],row['page']) if legacy else []
            role,title = self.chunk_section(row['section_role'],row['section_title'],row['start_offset'],row['end_offset'],supplements)
            result.append({'projectId':pid,'documentId':row['document_id'],'title':row['title'],'page':row['page'],'pageLabel':row['label'],'chunkId':cid,'quote':row['text'],'excerpt':row['text'],'sha256':row['sha256'],'authors':metadata.get('authors',[]),'year':metadata.get('year'),'doi':metadata.get('doi'),'indexRevision':row['revision_id'],'sectionTitle':title,'sectionRole':role,'blockType':row['block_type'],'qualityWarnings':json.loads(row['quality_json']),'score':score})
            if reader:
                result[-1]['sha256'] = reader_sha
            if distinct_pages:
                page = self.db.execute('SELECT text,metadata_json FROM revision_pages WHERE revision_id=? AND page=?',(row['revision_id'],row['page'])).fetchone()
                blocks = corrected_page_sections(json.loads(page['metadata_json']),supplements).get('blocks',[])
                excluded = self.reference_ranges(row['revision_id'],row['page'],legacy=legacy)
                blocks = [b for b in blocks if not any(b['startOffset']<end and b['endOffset']>start for start,end in excluded)]
                evidence = select_evidence(page['text'],blocks,queries,anchor=(row['start_offset'],row['end_offset']))
                if evidence:
                    result[-1].update(evidence,quote=evidence['excerpt'],chunkId='page:'+str(row['page']),
                                      anchorChunkId=cid,blockType='page_windows')
        return {'items':result,'method':method,'semanticSearch':semantic_searched,'semanticStatus':semantic_status,'sparseStatus':sparse_status}

    def classify(self,args):
        project = self.project(args.get('projectId'),active=True)['id']
        topics = args.get('topics')
        if not isinstance(topics,list) or not 1 <= len(topics) <= 6:
            raise ValueError('请选择 1–6 个有检索词的文献主题')
        selected=args.get('documentIds')
        if selected is not None:
            if not isinstance(selected,list) or not 1<=len(selected)<=200 or any(not self.db.execute('SELECT 1 FROM documents WHERE id=? AND project_id=?',(did,project)).fetchone() for did in selected):raise ValueError('待分类文献不存在或不属于当前集合')
        groups, seen = [], set()
        for topic in topics:
            if not isinstance(topic,dict):
                raise ValueError('文献主题格式无效')
            name = normalized_text(topic.get('name'))
            queries = topic.get('queries')
            if (not name or len(name)>120 or name in seen or not isinstance(queries,list) or
                not 1 <= len(queries)<=4 or any(not isinstance(q,str) or not q.strip() or len(q)>300 for q in queries)):
                raise ValueError('请提供不同的主题及每个主题的 1–4 个检索词')
            seen.add(name)
            # The selected topic name is another explicit retrieval phrase.
            searches=[self.search({'projectId':project,'documentId':did,'queries':[*queries,name],'limit':2,'retrieval':'hybrid'}) for did in selected] if selected else [self.search({'projectId':project,'queries':[*queries,name],'limit':15,'retrieval':'hybrid'})]
            search={'items':[hit for result in searches for hit in result['items']],'sparseStatus':searches[0]['sparseStatus']}
            documents = {}
            for hit in search['items']:
                documents.setdefault(hit['documentId'],hit)
            groups.append({'topic':name,'hits':list(documents.values())[:200 if selected else 4],'sparseStatus':search['sparseStatus'],
                           'reviewState':'candidate' if documents else 'undetermined'})
        return {'groups':groups,'method':'retrieval_topic_suggestions','note':'同一文献可匹配多个主题；未命中不表示排除。保留原文页作为人工核对依据。'}

    def supplements(self, revision, page):
        # Old index revisions are immutable. Scan their stored text once per
        # revision/request and retain only the offsets of confirmed supplements.
        if revision not in self._legacy_supplements:
            pages, heading = {}, None
            for row in self.db.execute('SELECT page,text FROM revision_pages WHERE revision_id=? ORDER BY page',(revision,)):
                spans, heading = supplement_spans(row['text'],heading)
                if spans:
                    pages[row['page']] = spans
            self._legacy_supplements[revision] = pages
        return self._legacy_supplements[revision].get(page,[])

    def supplement_outline(self, revision, original):
        # Rebuild navigation from corrected blocks only for an opened older
        # document that had an outline and a separately identified supplement.
        if not original or not self._legacy_supplements.get(revision):
            return original
        if revision not in self._legacy_outlines:
            rows=self.db.execute("""SELECT page,label,json_extract(metadata_json,'$.blocks') AS blocks
                FROM revision_pages WHERE revision_id=? ORDER BY page""",(revision,))
            pages=(dict(corrected_page_sections({'blocks':json.loads(r['blocks'] or '[]')},
                                                self.supplements(revision,r['page'])),page=r['page'],pageLabel=r['label'])
                   for r in rows)
            self._legacy_outlines[revision]=section_outline(pages)
        return self._legacy_outlines[revision]

    @staticmethod
    def chunk_section(role, title, start, end, supplements):
        if role=='references' and supplements:
            parts=list(section_parts(start,end,supplements))
            if parts and all(heading for _,_,heading in parts):
                names={heading for _,_,heading in parts}
                return 'other', next(iter(names)) if len(names)==1 else None
        return role, title

    def reference_ranges(self, revision, page, legacy=False):
        current = self.db.execute('SELECT text,metadata_json FROM revision_pages WHERE revision_id=? AND page=?', (revision,page)).fetchone()
        if not current:
            return []
        metadata = json.loads(current['metadata_json'])
        ranges = [(b['startOffset'],b['endOffset']) for b in metadata.get('blocks',[]) if b.get('sectionRole')=='references']
        if not legacy:
            return ranges
        previous = self.db.execute('SELECT text,metadata_json FROM revision_pages WHERE revision_id=? AND page=?', (revision,page-1)).fetchone()
        preceding = bibliography_span(previous['text']) if previous else None
        continuing = previous is not None and (json.loads(previous['metadata_json']).get('sectionRole')=='references' or
            (preceding is not None and preceding[1]==len(previous['text'])))
        supplements = self.supplements(revision,page)
        text = current['text']
        for a,b,heading in section_parts(0,len(text),supplements):
            if not heading:
                span=bibliography_span(text[a:b],continuing=continuing and a==0)
                if span:
                    ranges.append((a+span[0],a+span[1]))
        # A legacy stored role and a printed heading can identify the same
        # entries. Return a bounded union, without masking a recovered supplement.
        result=[]
        for a,b in sorted((low,high) for start,end in ranges for low,high,heading in
                          section_parts(max(0,start),min(len(text),end),supplements) if not heading):
            if result and a<=result[-1][1]:
                result[-1]=(result[-1][0],max(result[-1][1],b))
            else:
                result.append((a,b))
        return result

    def cloudEvidenceAccess(self, args):
        # Use the same revision and PDF checks as the reader. Return
        # decisions only; model context assembly does not need copies of full pages.
        refs = args['references']
        if not isinstance(refs, list) or len(refs) > 100:
            raise ValueError('Invalid record evidence batch')
        allowed = []
        file_hashes = {}
        for ref in refs:
            try:
                if not (ref.get('indexRevision') and ref.get('sha256')):
                    continue
                page = self.source({'projectId': ref['projectId'], 'documentId': ref['documentId'],
                                    'page': ref['page'], 'indexRevision': ref['indexRevision'],
                                    'expectedSha256': ref['sha256'], 'includeArchived': True,
                                    'evidenceOnly': True}, file_hashes=file_hashes)
                if page['pageText']:
                    allowed.append(ref['key'])
            except (KeyError, TypeError, ValueError):
                continue
        return allowed

    def readingPages(self, args):
        pages = args.get('pages')
        if not isinstance(pages,list) or not 1<=len(pages)<=12 or any(type(page) is not int or page<1 for page in pages):
            raise ValueError('待准备的阅读页码无效')
        scope = {'projectId':args['projectId'],'documentId':args['documentId'],
                 'indexRevision':args.get('indexRevision'),'includeArchived':True,'readingBody':True}
        items, file_hashes = [], {}
        for page in pages:
            source = self.source({**scope,'page':page},file_hashes=file_hashes)
            scope['indexRevision'] = source['indexRevision']
            item = {key:source[key] for key in ('page','pageText','indexRevision','blocks','referenceRanges','readingHeadings','readingOrder') if key in source}
            if 'readingHeadings' not in item and source.get('path'):
                item['path'] = source['path']
            item['document'] = {key:source['document'].get(key) for key in ('authors','title')}
            items.append(item)
        return items

    def source(self, args, *, file_hashes=None):
        # Only a local reading bookmark may follow the current edition or its last page.
        # Citation, evidence, and cloud requests keep their exact revision and page checks.
        resume = args.get('resumeReadingPosition') is True and not args.keys() - {
            'projectId', 'documentId', 'page', 'indexRevision', 'includeArchived', 'resumeReadingPosition', 'tableDirectory'}
        pid = self.project(args.get('projectId'), active=not args.get('includeArchived',False))['id']  # explicit history access preserves archived revisions
        row = self.db.execute('SELECT * FROM documents WHERE id=? AND project_id=?', (str(args.get('documentId')),pid)).fetchone()
        if not row:
            if resume:
                return {'documentUnavailable': True, 'notice': '上次阅读的文献已从此集合移除。'}
            raise ValueError('该文献不属于此项目或不存在')
        if args.get('currentRevisionOnly') and (not row['active_revision'] or args.get('indexRevision') != row['active_revision']):
            raise ValueError('PDF 索引版本已变化，请重新检索后再打开当前版本来源')
        chunk = None
        requested_page = args.get('page')
        if requested_page is not None and (type(requested_page) is not int or requested_page<1):
            raise ValueError('物理 PDF 页码须为正整数')
        page = requested_page or 1
        revision=args.get('indexRevision') or row['active_revision']
        page_chunk = re.fullmatch(r'page:([1-9][0-9]*)',str(args.get('chunkId','')))
        if page_chunk:
            if requested_page is not None and requested_page!=int(page_chunk[1]):
                raise ValueError('文献引用片段不在指定的物理 PDF 页')
            page=int(page_chunk[1])
        if args.get('chunkId') and not page_chunk:
            c=self.db.execute('SELECT * FROM chunks WHERE id=? AND document_id=? AND project_id=?',(str(args['chunkId']),row['id'],pid)).fetchone()
            if not c:raise ValueError('文献引用片段不存在或不属于此文献')
            if args.get('indexRevision') and c['revision_id']!=args['indexRevision']:raise ValueError('引用片段不属于指定索引版本')
            if requested_page is not None and c['page']!=requested_page:raise ValueError('引用片段不在指定的物理 PDF 页')
            page,revision=c['page'],c['revision_id']
            chunk={'id':c['id'],'text':c['text'],'startOffset':c['start_offset'],'endOffset':c['end_offset'],'indexRevision':revision,'sectionTitle':c['section_title'],'sectionRole':c['section_role'],'blockType':c['block_type'],'qualityWarnings':json.loads(c['quality_json']),'rawRanges':json.loads(c['raw_ranges_json'])}
        elif not args.get('indexRevision') and args.get('includeArchived') and args.get('expectedSha256'):
            legacy=self.db.execute('SELECT id FROM index_revisions WHERE id=? AND document_id=?',(row['id']+':legacy',row['id'])).fetchone()
            if legacy:revision=legacy['id']
        if revision and not self.db.execute('SELECT 1 FROM index_revisions WHERE id=? AND document_id=?',(revision,row['id'])).fetchone():
            if not resume:
                raise ValueError('文献索引版本不存在或不属于此文献')
            revision=row['active_revision']
        row=dict(row)
        selected_index=self.db.execute('SELECT metadata_json FROM index_revisions WHERE id=? AND document_id=?',(revision,row['id'])).fetchone()
        pinned=json.loads(selected_index['metadata_json']) if selected_index else {}
        if pinned.get('sha256'):
            row.update(sha256=pinned['sha256'],managed_path=pinned['managedPath'],page_count=pinned['pageCount'])
        if args.get('expectedSha256') and args['expectedSha256']!=row['sha256']:raise ValueError('引用 PDF 校验值与固定文献版本不一致')
        if row['page_count'] and page>row['page_count']:
            if not resume:
                raise ValueError('引用页码超出 PDF 页数')
            page=row['page_count']
        p=self.db.execute('SELECT * FROM revision_pages WHERE revision_id=? AND page=?',(revision,page)).fetchone()
        page_meta=json.loads(p['metadata_json']) if p else {}
        page_text = p['text'] if p else ''
        page_status = p['status'] if p else 'missing'
        document = self.document(row,revision)
        if p and document['parser']!=PARSER:
            supplements=self.supplements(revision,page)
            page_meta=corrected_page_sections(page_meta,supplements)
            document['outline']=self.supplement_outline(revision,document['outline'])
            if chunk:
                chunk['sectionRole'],chunk['sectionTitle']=self.chunk_section(
                    chunk['sectionRole'],chunk['sectionTitle'],chunk['startOffset'],chunk['endOffset'],supplements)
        document['attachments']=[self.document(r) for r in self.db.execute("SELECT * FROM documents WHERE project_id=? AND json_extract(metadata_json,'$.parentDocumentId')=? ORDER BY created_at",(pid,row['id']))]
        if not (args.get('evidenceOnly') or args.get('readingBody')):
            original = json.loads(row['metadata_json'])
            if original.get('zotero'):
                document['zotero'] = original['zotero']
            if original.get('tags'):
                document['tags'] = original['tags']
        if p and args.get('evidenceOnly') is True:
            excluded = self.reference_ranges(revision,page,legacy=document['parser']!=PARSER)
            if chunk and (chunk['sectionRole']=='references' or any(chunk['startOffset']<end and chunk['endOffset']>start for start,end in excluded)):
                chunk, page_text, page_status = None, '', 'references'
            elif not chunk and excluded:
                kept, position = [], 0
                for start,end in sorted(excluded):
                    if position<start:kept.append(page_text[position:start])
                    position = max(position,end)
                kept.append(page_text[position:])
                page_text = '\n'.join(part.strip() for part in kept if part.strip())
                if not page_text:page_status = 'references'
        path = None
        if row['managed_path']:
            target = (self.root / row['managed_path']).resolve()
            if not target.is_relative_to(self.root) or not target.is_file():
                raise ValueError('受管 PDF 副本不存在')
            if file_hashes is None:
                checksum = file_sha256(target)
            else:
                # A batch often cites several pages from one PDF. Share the digest
                # only within this request and only while that file is unchanged.
                info = target.stat()
                identity = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
                if identity not in file_hashes:
                    file_hashes[identity] = file_sha256(target)
                checksum = file_hashes[identity]
            if checksum != row['sha256']:
                raise ValueError('受管 PDF 副本校验失败，无法保证引用对应原文')
            path = str(target)
        result = {'document':document,'path':path,'page':page,'pageLabel':p['label'] if p else str(page),'pageText':page_text, 'pageStatus':page_status, 'rawPageText':p['raw_text'] if p and args.get('evidenceOnly') is not True else '', 'chunk':chunk,'indexRevision':revision,'sectionTitle':page_meta.get('sectionTitle'),'sectionRole':page_meta.get('sectionRole','other'),'qualityWarnings':page_meta.get('qualityWarnings',[]),'blocks':page_meta.get('blocks',[]),'readingOrder':page_meta.get('readingOrder','legacy'),'offsetSemantics':page_meta.get('offsetSemantics','legacy offsets address preserved legacy pageText')}
        if args.get('tableDirectory') is True and p and path:
            document['tableDirectory']=literature_tables.directory(self.db,revision)
        if args.get('tableEvidence') and p and path:
            requested=args['tableEvidence']
            if not (requested is True or isinstance(requested,dict)):raise ValueError('表格定位参数无效')
            tables=literature_tables.evidence(self.db,revision,path,page,requested)
            result['tableEvidence']=[t for t in tables if not any(
                t['offset']<end and t['offset']+len(t['text'])>start
                for start,end in self.reference_ranges(revision,t['page'],legacy=document['parser']!=PARSER))]
        if args.get('readingBody') is True and p:
            result['referenceRanges'] = self.reference_ranges(revision,page,legacy=document['parser']!=PARSER)
            result['citationAnchors'] = page_meta.get('citationAnchors',[])
            if 'readingHeadings' in page_meta:
                result['readingHeadings'] = page_meta['readingHeadings']
            elif args.get('readPrintedHeadings') is True and path:
                result['readingHeadings'] = legacy_reading_headings(path, page)
        if args.get('findOpenJob') is True and not path:
            job = self.db.execute("""SELECT j.id, j.status FROM jobs j JOIN job_items i ON i.job_id=j.id
                WHERE j.project_id=? AND j.status IN ('queued','running','interrupted')
                AND i.status IN ('pending','running') AND json_extract(i.candidate_json,'$.attachTo')=?
                AND json_extract(i.candidate_json,'$.sourceType') IN ('pmc_open_access','verified_open_access')
                ORDER BY j.created_at DESC,j.id LIMIT 1""", (pid,row['id'])).fetchone()
            if job:
                result['openJob'] = dict(job)
        return result


def main():
    try:
        request = json.load(sys.stdin)
        store = Store(request['root'])
        method = request['method']
        allowed = {'projects','projectCreate','projectUpdate','projectArchive','jobCreate','job','jobCancel','jobResume','jobRun','jobInterrupted','recover','documents','analytics','paperRelations','collectionMap','journalImpactFactor','paperReferences','referenceMatches','missingFullText','batchAttachments','search','classify','source','readingPages','cloudEvidenceAccess','folders','updateMetadata','attachmentCandidate','markManualPDF','saveWritingExcerpt','writingExcerpts','writingExcerpt','removeWritingExcerpt','methodPassages'}
        if method not in allowed | {'backfillSearch','indexSentences'}:
            raise ValueError('未知文献库操作')
        result = getattr(store,method)(request.get('args') or {})
        print(js({'ok':True,'result':result}))
    except Exception as exc:
        print(js({'ok':False,'error':str(exc)[:1500]}))
        sys.exit(1)


if __name__ == '__main__':
    main()
