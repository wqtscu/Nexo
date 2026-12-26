"""Named folder imports retain their own membership and experiment associations."""
import hashlib
import re
from pathlib import PurePosixPath

from lab_notebook import record


def add_member(store, project, info, dataset):
    if not isinstance(info, dict):
        raise ValueError('文件夹信息无效')
    key, name, relative = (info.get(k) for k in ('key', 'name', 'relative'))
    if not isinstance(key, str) or not re.fullmatch('[0-9a-f]{64}', key):
        raise ValueError('文件夹标识无效')
    if not isinstance(name, str) or not name.strip() or '/' in name or len(name) > 255:
        raise ValueError('文件夹名称无效')
    if not isinstance(relative, str) or not relative or len(relative) > 4096 or PurePosixPath(relative).is_absolute() or any(part in ('', '.', '..') for part in relative.split('/')) or '\x00' in relative:
        raise ValueError('文件夹内相对路径无效')
    folder_id = 'folder-' + hashlib.sha256((project + ':' + key).encode()).hexdigest()
    existing = next((r for r in store.list(project,'data_folder') if r['id'] == folder_id), None)
    payload = dict(existing['payload']) if existing else {'name':name, 'members':{}, 'record_ids':[]}
    member = {'id':dataset['id'], 'revision':dataset['revision']}
    if payload['members'].get(relative) != member:
        payload['members'][relative] = member
        store.put('data_folder',payload,project,folder_id,existing['revision'] if existing else 0,origin='import',action='folder_member')


def set_links(store, project, args):
    if not store.db.in_transaction:
        store.db.execute('BEGIN IMMEDIATE')
    folder = store.get(args['folder_id'],project,'data_folder')
    ids = args.get('record_ids')
    if not isinstance(ids,list) or len(ids)>100 or any(not isinstance(i,str) for i in ids) or len(set(ids)) != len(ids):
        raise ValueError('请选择有效的实验记录')
    for i in ids:
        row = record(store,project,i)
        if row['payload'].get('entryType') == 'protocol':
            raise ValueError('请选择实验记录')
    if args.get('expected_revision') != folder['revision']:
        raise ValueError('文件夹关联已改变，请刷新后确认')
    if sorted(ids) == folder['payload']['record_ids']:
        return folder
    return store.put('data_folder',{**folder['payload'],'record_ids':sorted(ids)},project,folder['id'],
                     folder['revision'],action='folder_links')


def graph_rows(records):
    by_id = {r['id']:r for r in records}
    folders = []
    for row in records:
        if row['kind'] != 'data_folder':
            continue
        p = row['payload']
        folders.append({'id':row['id'],'title':p['name'],'kind':'data_folder','revision':row['revision'],
                        'members':[{'relative':path,**member} for path,member in sorted(p['members'].items()) if member['id'] in by_id],
                        'linkedRecords':[{'id':i,'name':by_id[i]['payload'].get('name','')} for i in p['record_ids'] if i in by_id]})
    return folders


def linked_members(folders, dataset_id=None):
    """Index only explicit folder associations by the pinned member version."""
    result = {}
    for folder in sorted(folders, key=lambda row:row['id']):
        data = folder['payload']
        if folder['state'] != 'confirmed' or not data.get('record_ids'):
            continue
        for relative, member in sorted(data['members'].items()):
            if dataset_id and member['id'] != dataset_id:
                continue
            key = member['id'], member['revision']
            result.setdefault(key, []).append({'id':folder['id'], 'revision':folder['revision'],
                'name':data['name'], 'relative':relative, 'datasetRevision':member['revision'],
                'recordIds':data['record_ids']})
    return result
