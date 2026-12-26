"""Retain cited inputs independently of the three-entry edit history."""
import json
import hashlib

def preserve_analysis_inputs(db):
    db.execute('CREATE TABLE IF NOT EXISTS analysis_inputs(analysis_id TEXT,id TEXT,revision INTEGER,body TEXT,hash TEXT,PRIMARY KEY(analysis_id,id,revision))')
    for row in db.execute("SELECT id,payload FROM records WHERE kind='analysis'").fetchall():
        payload=json.loads(row['payload'])
        parent=payload.get('parent_id')
        if parent:
            db.execute('INSERT OR IGNORE INTO analysis_inputs SELECT ?,id,revision,body,hash FROM analysis_inputs WHERE analysis_id=?',(row['id'],parent))
        for binding in payload.get('recipe',{}).get('bindings',[]):
            for prefix in ('association','sample'):
                key=(row['id'],binding.get(prefix+'_id'),binding.get(prefix+'_revision'))
                db.execute('INSERT OR IGNORE INTO analysis_inputs SELECT ?,id,revision,body,hash FROM revisions WHERE id=? AND revision=?',key)

def historical(db,id,revision,analysis_id=None):
    row=db.execute('SELECT body,hash FROM revisions WHERE id=? AND revision=?',(id,revision)).fetchone()
    if not row and analysis_id:
        row=db.execute('SELECT body,hash FROM analysis_inputs WHERE analysis_id=? AND id=? AND revision=?',(analysis_id,id,revision)).fetchone()
    if not row:raise ValueError('历史分析输入版本不存在')
    if hashlib.sha256(row['body'].encode()).hexdigest()!=row['hash']:raise ValueError('历史记录校验失败')
    return json.loads(row['body'])


def retain_draft_records(store, draft):
    # Use the same immutable revision store as analysis replay. The owner key
    # is the draft ID, and the snapshot is written with the draft transaction.
    for source in draft['payload'].get('draftEvidence', []):
        if source['kind'] != 'record':
            continue
        record = store.get(source['id'], draft['project_id'])
        if record['id'] == draft['id'] or record['kind'] not in ('experiment', 'operation', 'test'):
            raise ValueError('草稿依据必须是同一项目中的其他实验记录')
        row = store.db.execute('SELECT body,hash FROM revisions WHERE id=? AND revision=?',
                               (record['id'],source['revision'])).fetchone()
        if not row or hashlib.sha256(row['body'].encode()).hexdigest() != row['hash']:
            raise ValueError('引用的实验版本已不可用，请重新读取后提交')
        store.db.execute('INSERT INTO analysis_inputs VALUES(?,?,?,?,?)',
                         (draft['id'],record['id'],source['revision'],row['body'],row['hash']))


def draft_record_source(store, project, args):
    owner = store.get(args['draft_id'], project, 'experiment')
    reference = next((source for source in owner['payload'].get('draftEvidence', [])
                      if source['kind']=='record' and source['id']==args['record_id']
                      and source['revision']==args['revision']), None)
    if owner['payload'].get('draftSource') != 'codex' or reference is None:
        raise ValueError('这份实验版本不属于当前草稿的依据')
    record = historical(store.db,reference['id'],reference['revision'],analysis_id=owner['id'])
    if record['project_id'] != project or record['kind'] not in ('experiment','operation','test'):
        raise ValueError('这份实验版本不属于当前项目')
    return record
