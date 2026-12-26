"""Durable project resources in the existing revisioned research store.

Snapshots preserve the host's verified references independently of chat lifetime.
They are not executable instructions and never grant filesystem access.
"""
import hashlib
import json
import uuid

from lab_store import text


def schema(store):
    store.db.execute('CREATE TABLE IF NOT EXISTS workspace_snapshots(resource_id TEXT PRIMARY KEY REFERENCES records(id), body TEXT NOT NULL, sha256 TEXT NOT NULL)')


def unpack(store, record):
    row = store.db.execute('SELECT body,sha256 FROM workspace_snapshots WHERE resource_id=?', (record['id'],)).fetchone()
    if not row or row['sha256'] != record['payload'].get('snapshotSHA256') or hashlib.sha256(row['body'].encode()).hexdigest() != row['sha256']:
        raise ValueError('研究资料快照校验失败，原文件已保留')
    return {**record, 'snapshot': json.loads(row['body'])}


def register(store, project, payload, snapshot, resource_id=None):
    if payload.get('resourceType') not in ('data', 'figure', 'result'):
        raise ValueError('研究资料类型无效')
    key = payload.get('key')
    if not isinstance(key, str) or not key or len(key) > 400:
        raise ValueError('研究资料标识无效')
    if not isinstance(snapshot, dict):
        raise ValueError('研究资料快照无效')
    body = json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)
    if len(body.encode()) > 16 * 1024 * 1024:
        raise ValueError('研究资料快照过大')
    digest = hashlib.sha256(body.encode()).hexdigest()
    rid = resource_id or str(uuid.uuid5(uuid.NAMESPACE_URL, 'research-resource:' + project + ':' + key))
    old = store.db.execute('SELECT id FROM records WHERE id=?', (rid,)).fetchone()
    if old:
        existing = unpack(store, store.get(rid, project, 'research_resource'))
        if existing['payload']['snapshotSHA256'] != digest:
            raise ValueError('已有资料版本不可覆盖，请保存新的资料版本')
        return existing
    checked = {k: payload[k] for k in ('resourceType', 'key', 'name', 'source') if k in payload}
    checked['snapshotSHA256'] = digest
    record = store.put('research_resource', checked, project, rid, origin='computed', action='retain_research_resource')
    store.db.execute('INSERT INTO workspace_snapshots VALUES(?,?,?)', (rid, body, digest))
    return {**record, 'snapshot': snapshot}


def attach_agent_result(store, project, p):
    workflow_run = p['run']
    receipt = str(uuid.UUID(workflow_run['receipt']))
    rid = str(uuid.uuid5(uuid.NAMESPACE_URL, 'nexo-agent-run:' + receipt))
    # A retry after a lost reply must resolve the same destination, including after restart.
    new_project = p.get('newProjectName')
    new_record = p.get('newRecordName')
    if new_project is not None:
        project = str(uuid.uuid5(uuid.NAMESPACE_URL, 'nexo-agent-project:' + receipt))
    if p.get('requiredProject') and p['requiredProject'] != project:
        raise ValueError('请选择本次运行所属的数据库')
    record_id = (str(uuid.uuid5(uuid.NAMESPACE_URL, 'nexo-agent-record:' + receipt))
                 if new_record is not None else p['record_id'])
    store.db.execute('BEGIN IMMEDIATE')
    existing = store.db.execute('SELECT id FROM records WHERE id=?', (rid,)).fetchone()
    if existing:
        resource = unpack(store, store.get(rid, kind='research_resource'))
        source = resource['payload']['source']
        if (resource['project_id'] != project or source['recordRefs'][0]['id'] != record_id or
                source['chatId'] != p['chatId'] or source['messageId'] != p['messageId']):
            raise ValueError('这次运行已写入另一条实验记录')
        return {'resource': resource, 'record': store.get(record_id, project), 'reused': True}
    if new_project is not None:
        store.put('project', {'name': text(new_project, '数据库名称'), 'template_id': 'general', 'status': 'running'},
                  project, project, expected=0)
    else:
        store.get(project, kind='project')
    if new_record is not None:
        fields = {'name': text(new_record, '记录名称'), 'entryType': 'entry',
                  'status': 'planned', 'notes': '', 'experimentDate': '', 'researchLinks': []}
        if p.get('userCard'):
            fields['userCard'] = p['userCard']
        target = store.put('experiment', fields, project, record_id, expected=0)
    else:
        target = store.get(record_id, project)
    if target['kind'] not in ('experiment', 'operation', 'test'):
        raise ValueError('请选择此数据库中的实验记录')
    if new_record is None and target['revision'] != p['expected_revision']:
        raise ValueError('实验记录版本已改变，请重新选择后写入')
    if target['state'] not in ('draft', 'confirmed') or target['payload'].get('entryType') == 'protocol' or target['payload'].get('status') == 'archived':
        raise ValueError('请选择可写入的实验记录')
    attached_revision = target['revision'] + 1
    source = {'id': receipt, 'agentReceipt': receipt, 'chatId': p['chatId'], 'messageId': p['messageId'],
              'recordRefs': [{'id': target['id'], 'revision': attached_revision}]}
    payload = {'resourceType': 'result', 'key': 'agent-run:' + receipt, 'name': workflow_run['title'], 'source': source}
    snapshot = {'datasets': [], 'analysis': {'origin': 'workflow', 'status': 'completed', 'workflowRun': workflow_run}}
    resource = register(store, project, payload, snapshot, rid)
    updated = {**target['payload'], 'agentResultIds': [*target['payload'].get('agentResultIds', []), rid]}
    record = store.put(target['kind'], updated, project, target['id'], target['revision'], origin=target['origin'],
                       state=target['state'], action='attach_agent_result')
    return {'resource': resource, 'record': record, 'reused': False}


def run(store, method, p):
    schema(store)
    project = p.get('project_id')
    if method == 'workspace_retained':
        resources, failures = [], []
        for record in store.list(kind='research_resource'):
            try:
                resources.append(unpack(store, record))
            except (ValueError, TypeError, KeyError):
                failures.append({'id':record['id'], 'projectId':record['project_id']})
        return {'resources': resources, 'failures': failures}
    if method == 'workspace_attach_agent':
        return attach_agent_result(store, project, p)
    store.get(project, kind='project')
    if method == 'workspace_resources':
        return {'resources': [unpack(store, r) for r in store.list(project, 'research_resource')]}
    if method == 'workspace_resource':
        return unpack(store, store.get(p['id'], project, 'research_resource'))
    if method == 'workspace_register':
        return register(store, project, p.get('payload', {}), p.get('snapshot'))
    raise ValueError('未知研究工作区操作')
