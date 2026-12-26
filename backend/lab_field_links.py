"""Link observed notebook records to immutable instrument files by an exact identifier."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


RECORD_KINDS = ('operation', 'experiment', 'test')
SOURCE = 'observed_sample_identifier'
ID_COLUMNS = {'sample_id', 'sample id', 'sample', 'cell_id', 'cell id', '样品编号', '样品号', '电池编号'}
LABEL = re.compile(r'^(?:本次(?:的)?\s*)?(?:样品(?:编号|号|ID)?|电池(?:编号|号)|样本(?:编号|号)|sample\s*(?:id|number|no\.?)|cell\s*id)\s*[:：=#]?\s*', re.I)
CODE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._/\[\]()+-]{1,159}')
UNCERTAIN_ID = re.compile(r'(?:编号|标签|条码|sample\s*id).{0,8}(?:有误|不确定|待核对|写错|uncertain|unknown)|(?:更正为|应改为|实际编号为|错标为|corrected to|wrongly labeled)\s*[:：]?\s*[A-Za-z0-9._/\[\]()+-]*\d', re.I)
PHOTO_LABEL = re.compile(r'(?:sample[ _-]?id|cell[ _-]?id|样品编号|电池编号)\s*[:：=]\s*(.+)', re.I)


def scan_photos(store, record):
    host = os.environ.get('NEXO_SAMPLE_LABEL_HOST', '')
    if not os.path.isabs(host) or not os.access(host, os.X_OK):
        return
    for asset_id in record['payload'].get('attachment_ids') or []:
        row = store.db.execute("""SELECT payload FROM records WHERE id=? AND kind='asset' AND project_id=?
            AND id NOT IN (SELECT asset_id FROM field_image_labels) AND id NOT IN (SELECT record_id FROM trash)""",
            (asset_id, record['project_id'])).fetchone()
        if not row:
            continue
        asset = json.loads(row['payload'])
        if Path(asset.get('filename', '')).suffix.lower() not in {'.jpg','.jpeg','.png','.heic','.tif','.tiff'} or not 0 < asset.get('bytes',0) <= 12*1024*1024:
            continue
        try:
            with store.path(asset['relative_path']).open('rb') as image:
                raw = image.read(12*1024*1024+1)
            if hashlib.sha256(raw).hexdigest() != asset['sha256']:
                continue
            reply = subprocess.run([host, '--local-sample-labels'], input=raw, capture_output=True, check=True, timeout=8)
            values = json.loads(reply.stdout)
            if not isinstance(values,list):
                continue
            labels = []
            for value in values:
                m = PHOTO_LABEL.fullmatch(value.strip()) if isinstance(value,str) else None
                if m and identifier(m[1]):
                    labels.append({'value':m[1].strip(), 'quote':value.strip(), 'field':'photoLabel',
                                   'assetId':asset_id, 'imageSHA256':asset['sha256']})
            store.db.execute('INSERT OR IGNORE INTO field_image_labels VALUES(?,?,?,?)',
                             (asset_id,record['project_id'],asset['sha256'],json.dumps(labels)))
        except (OSError, ValueError, subprocess.SubprocessError):
            continue


def identifier(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    # Preserve case, zero padding and punctuation. Common names are poor identifiers.
    if CODE.fullmatch(value) and any(c.isdigit() for c in value):
        return value
    return None


def data_identity(parsed):
    if parsed.get('instrument_metadata') is not None:
        test = parsed['instrument_metadata'].get('neware', {}).get('protocol', {}).get('test', {})
        code = identifier(test.get('SN'))
        return {'value': code, 'field': 'TestInfo.xml/SN'} if code else None
    fields = [f for f in parsed['fields'] if f.strip().casefold() in ID_COLUMNS]
    if not fields or not parsed['rows']:
        return None
    code = identifier(parsed['rows'][0].get(fields[0]))
    if not code or any(identifier(row.get(f)) != code for row in parsed['rows'] for f in fields):
        return None
    return {'value': code, 'field': fields[0]}


def observations(record, store):
    if (not record or record['kind'] not in RECORD_KINDS or record['state'] != 'confirmed'
            or record['origin'] not in ('human','import')):
        return []
    p = record['payload']
    default_status = 'planned' if record['kind'] in ('experiment','test') else None
    if p.get('entryType') == 'protocol' or p.get('status',default_status) in ('archived', 'planned'):
        return []
    facts = []
    sample = (p.get('structuredExperiment') or {}).get('sampleId')
    if sample:
        facts.append({'value':identifier(sample),'field':'structuredExperiment.sampleId','quote':sample})
    for key in ('captureText', 'notes'):
        text = p.get(key)
        if not isinstance(text, str):
            continue
        if UNCERTAIN_ID.search(text):
            return []
        for clause in re.split(r'[,，。；;\n\r]', text):
            clause = clause.strip()
            label = LABEL.match(clause)
            if label:
                facts.append({'value':identifier(clause[label.end():]),'field':key,'quote':clause})
    ids = p.get('attachment_ids', [])
    if ids:
        for row in store.db.execute("""SELECT labels FROM field_image_labels WHERE project_id=?
                AND asset_id IN (SELECT value FROM json_each(?)) AND asset_id NOT IN (SELECT record_id FROM trash)""",
                (record['project_id'],json.dumps(ids))):
            facts.extend(json.loads(row[0]))
    return facts


def enrolled(store, project, dataset_id):
    return store.db.execute('SELECT * FROM field_link_inputs WHERE project_id=? AND dataset_id=? AND enabled=1',
                            (project, dataset_id)).fetchone()


def enroll(store, project, dataset, identity):
    if not identity:
        return {'status': 'no_identifier'}
    # Existing notebooks can predate local label recognition. Revisit only
    # confirmed records that reference an image with no cached scan.
    if os.environ.get('NEXO_SAMPLE_LABEL_HOST'):
        older = store.db.execute("""SELECT r.* FROM records r WHERE r.project_id=? AND r.state='confirmed'
            AND r.kind IN ('experiment','operation','test') AND r.id NOT IN (SELECT record_id FROM trash)
            AND EXISTS (SELECT 1 FROM json_each(r.payload,'$.attachment_ids') j JOIN records a ON a.id=j.value
                WHERE a.project_id=r.project_id AND a.kind='asset' AND a.id NOT IN (SELECT asset_id FROM field_image_labels)
                AND (substr(lower(json_extract(a.payload,'$.filename')),-4) IN ('.png','.jpg','.tif')
                     OR substr(lower(json_extract(a.payload,'$.filename')),-5) IN ('.jpeg','.heic','.tiff')))""", (project,))
        for row in older:
            item=store.decode(row)
            changed(store,project,old=item,new=item)
    store.db.execute('INSERT OR IGNORE INTO field_link_inputs VALUES (?,?,?,?,1)',
                     (dataset['id'], project, identity['value'], identity['field']))
    entry = enrolled(store, project, dataset['id'])
    return reconcile(store, project, entry) if entry else {'status': 'manual'}


def manual(store, project, dataset_id):
    store.db.execute("""INSERT INTO field_link_inputs VALUES(?,?,'','',0)
                     ON CONFLICT(dataset_id) DO UPDATE SET enabled=0""", (dataset_id, project))
    decision(store,dataset_id,'manual')


def decision(store, dataset_id, status, **details):
    store.db.execute('''INSERT INTO field_link_decisions VALUES(?,?) ON CONFLICT(dataset_id)
        DO UPDATE SET status=excluded.status WHERE status!=excluded.status''',(dataset_id,status))
    return {'status':status, **details}


def reconcile(store, project, source):
    code = source['sample_id']
    matches = []
    conflict = False
    for row in store.db.execute("""SELECT * FROM records WHERE project_id=? AND kind IN ('experiment','operation','test')
                                AND state='confirmed' AND id NOT IN (SELECT record_id FROM trash)""", (project,)):
        record = store.decode(row)
        facts = observations(record, store)
        identifiers = {fact['value'] for fact in facts}
        if code in identifiers:
            if len(identifiers) != 1:
                conflict = True
                break
            matches.append((record, facts[0]))
            if len(matches) == 2:
                break
    dataset = store.get(source['dataset_id'], project, 'dataset')
    links = [store.decode(row) for row in store.db.execute("""SELECT * FROM records WHERE project_id=? AND kind='record_file'
            AND json_extract(payload,'$.dataset_id')=? AND id NOT IN (SELECT record_id FROM trash) ORDER BY created_at,id""",
            (project, dataset['id']))]
    explicit = any(link['state'] == 'confirmed' and link['payload'].get('source') != SOURCE for link in links)
    target = matches[0][0] if len(matches) == 1 and not explicit and not conflict else None
    previous = None
    for link in links:
        if link['payload'].get('source') != SOURCE:
            continue
        if target and link['payload']['record_id'] == target['id'] and previous is None:
            previous = link
        elif link['state'] == 'confirmed':
            store.put('record_file', link['payload'], project, link['id'], link['revision'],
                      origin='computed', state='rejected', actor='nexo', action='field_link_withdrawn')
    if not target:
        if explicit:
            return decision(store,dataset['id'],'manual')
        if conflict:
            return decision(store,dataset['id'],'conflicting_observation')
        return decision(store,dataset['id'],'ambiguous' if matches else 'awaiting_record')
    asset = store.get(dataset['payload']['asset_id'], project, 'asset')
    evidence = {**matches[0][1], 'sourceField': source['source_field'], 'sourceSHA256': asset['payload']['sha256']}
    if not previous or previous['state'] != 'confirmed' or previous['payload'].get('evidence') != evidence:
        payload = {'record_id': target['id'], 'record_revision': target['revision'], 'dataset_id': dataset['id'],
                   'dataset_revision': dataset['revision'], 'source': SOURCE, 'evidence': evidence,
                   'description': '现场记录与原始数据中的样品编号完全一致'}
        previous = store.put('record_file', payload, project, previous and previous['id'], previous and previous['revision'],
                             origin='computed', actor='nexo', action='field_link')
    # A link can outlive the notebook's rolling edit history. Pin its actual
    # source revision in the same transaction that publishes the association.
    store.db.execute('''INSERT OR IGNORE INTO analysis_inputs
        SELECT ?,id,revision,body,hash FROM revisions WHERE id=? AND revision=?''',
        (previous['id'],target['id'],previous['payload']['record_revision']))
    return decision(store,dataset['id'],'linked',recordId=target['id'],linkId=previous['id'],evidence=evidence)


def verify_link(store, link, dataset_sha):
    from lab_history import historical
    from lab_parsers import digest
    from lab_store import sha
    payload = link['payload']
    proof = payload['evidence']
    record = historical(store.db, payload['record_id'], payload['record_revision'], link['id'])
    if record['project_id'] != link['project_id'] or proof['sourceSHA256'] != dataset_sha:
        raise ValueError('现场记录与原始文件版本不一致')
    if proof['field'] == 'photoLabel':
        asset_id = proof['assetId']
        if asset_id not in record['payload'].get('attachment_ids', []):
            raise ValueError('标签照片不属于该版本的现场记录')
        photo = store.get(asset_id, link['project_id'], 'asset')['payload']
        path = store.path(photo['relative_path'])
        if photo['sha256'] != proof['imageSHA256'] or not path.is_file() or digest(path) != photo['sha256']:
            raise ValueError('现场标签照片校验失败，请核对原始附件')
    return {'recordId': record['id'], 'revision': record['revision'], 'sha256': sha(record)}


def changed(store, project, old=None, new=None):
    before = observations(old, store)
    if new:
        scan_photos(store, new)
    after = observations(new, store)
    if before == after:
        return
    for code in {fact['value'] for fact in before+after if fact['value']}:
        sources = store.db.execute('''SELECT * FROM field_link_inputs WHERE project_id=? AND sample_id=? AND enabled=1
            AND dataset_id NOT IN (SELECT record_id FROM trash)''', (project, code)).fetchall()
        for source in sources:
            reconcile(store, project, source)
