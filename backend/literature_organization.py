"""Local bibliographic edits and folder membership; source libraries stay read-only."""
import json
import re

def folder(value):
    if not isinstance(value,str) or len(value)>500: raise ValueError('文献文件夹路径无效')
    parts=[p.strip() for p in value.split('/')]
    if not parts or len(parts)>12 or any(not p or p in ('.','..') or len(p)>100 or '\\' in p for p in parts): raise ValueError('使用如 电化学/阻抗 的文件夹路径')
    return '/'.join(parts)

def update(store,args):
    from literature_store import now, js
    pid=store.project(args.get('projectId'),active=True)['id']
    ids=args.get('documentIds') or [args.get('documentId')]
    if not isinstance(ids,list) or not 1<=len(ids)<=200 or len(set(ids))!=len(ids): raise ValueError('请选择 1–200 篇文献')
    patch=args.get('metadata',{})
    if not isinstance(patch,dict) or set(patch)-{'title','authors','journal','year','affiliations','folders','doi',
                                              'volume','issue','pages','articleNumber','publisher','issn'}:raise ValueError('题录字段无效')
    clean={}
    for key,value in patch.items():
        if key in ('authors','affiliations','folders'):
            if not isinstance(value,list) or len(value)>100 or any(not isinstance(v,str) or not v.strip() or len(v)>500 for v in value):raise ValueError('题录列表内容无效')
            clean[key]=list(dict.fromkeys(folder(v) if key=='folders' else v.strip() for v in value))
        elif key=='doi':
            if not isinstance(value,str) or not re.fullmatch(r'10\.\d{4,9}/[^\s<>]+',value):raise ValueError('DOI 无效')
            clean[key]=value.lower()
        elif key=='year':
            if value is not None and (type(value)!=int or not 1500<=value<=3000):raise ValueError('发表年份无效')
            clean[key]=value
        else:
            if not isinstance(value,str) or len(value)>1000 or key=='title' and not value.strip():raise ValueError('题录文本无效')
            clean[key]=value.strip()
    with store.db:
        rows=[]
        for did in ids:
            row=store.db.execute('SELECT * FROM documents WHERE project_id=? AND id=?',(pid,did)).fetchone()
            if not row:raise ValueError('文献不存在或不属于集合')
            rows.append(row)
        for row in rows:
            meta=json.loads(row['metadata_json'])
            if args.get('onlyMissing') is True:
                if not clean.get('doi') or str(meta.get('doi') or '').lower()!=clean['doi']:
                    continue
                changes={key:value for key,value in clean.items() if value and not meta.get(key)}
            else:
                changes=clean
            if changes:
                meta.update(changes)
                store.db.execute('UPDATE documents SET title=?,metadata_json=?,updated_at=? WHERE id=?',(changes.get('title',row['title']),js(meta),now(),row['id']))
    return {'updated':ids,'metadata':clean,'note':'题录和分类已更新；全文索引保持与对应 PDF 一致。'}
