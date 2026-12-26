"""Independent, local-only readers for user-selected bibliographic sources.

No Zotero/EndNote implementation is bundled. Column names are interoperability
facts; supported shapes are checked before querying. Never opens the original
database with SQLite: even a read-only WAL connection may create a shared-memory
sidecar. Only stable read-only file copies are opened and backed up in our cache.
"""
from pathlib import Path, PureWindowsPath
from configparser import ConfigParser, Error as ConfigError
from urllib.parse import urlparse, unquote
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import sys
import time

MAX_DB = 512 * 1024 * 1024
MAX_RIS = 32 * 1024 * 1024
MAX_ITEMS = 50000
MAX_IMPORT = 10000


def fail(message):
    raise ValueError(message)


def checked_path(value, directory=False):
    if not isinstance(value, str) or not value or '\0' in value:
        fail('请选择有效的本地文件路径')
    if os.name != 'nt' and (PureWindowsPath(value).drive or value.startswith('\\\\')):
        fail('该附件使用 Windows 路径；请在当前系统重新选择对应附件目录')
    p = Path(value)
    if not p.is_absolute() or '..' in p.parts:
        fail('只接受无上级跳转的本地绝对路径')
    for entry in [*reversed(p.parents), p]:
        info = entry.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            fail('文献来源和附件路径不能经过符号链接或重解析点')
    info = p.stat()
    if directory is True and not stat.S_ISDIR(info.st_mode):
        fail('附件目录必须是本地文件夹')
    if directory is False and not stat.S_ISREG(info.st_mode):
        fail('来源必须是普通文件')
    if directory is None and not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
        fail('来源必须是本地文件或文件夹')
    return p


def zotero_database(value):
    # A folder and its database must share the same source identity and storage
    # root. Validate both paths; choosing a folder never relaxes link checks.
    source = checked_path(value, directory=None)
    if source.is_dir():
        try:
            source = checked_path(str(source / 'zotero.sqlite'))
        except FileNotFoundError:
            fail('所选文件夹中没有 zotero.sqlite。请选择 Zotero 数据目录，或直接选择数据库文件。')
    return source


def signature(p):
    try:
        s = p.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(s.st_mode):
        fail('来源数据库附属文件必须是普通文件，不能是链接')
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]


def copy_readonly(src, dst, maximum):
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0)
    fd = os.open(src, flags)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_size > maximum:
            fail('文献来源超过文件大小限制')
        digest = hashlib.sha256()
        with os.fdopen(fd, 'rb', closefd=False) as handle, open(dst, 'xb') as target:
            length = 0
            while True:
                chunk = handle.read(1024 * 1024)
                if not chunk:
                    break
                length += len(chunk)
                if length > maximum:
                    fail('文献来源在读取期间增长，超过大小限制')
                target.write(chunk)
                digest.update(chunk)
        after = os.fstat(fd)
        if (before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            fail('来源在读取期间改变，请关闭文献管理器后重试')
        return digest.hexdigest()
    finally:
        os.close(fd)


def sqlite_snapshot(source, folder):
    # A stable DB+WAL pair is staged first. SQLite then interprets WAL commit
    # boundaries and creates a self-contained backup. SHM is rebuilt locally.
    files = [source, Path(str(source) + '-wal')]
    if signature(Path(str(source) + '-journal')):
        fail('数据库存在回滚日志，请正常关闭 Zotero 后重试')
    for attempt in range(3):
        stage = folder / ('capture-' + str(attempt))
        stage.mkdir()
        try:
            before = [signature(p) for p in files]
            if before[0] is None:
                fail('Zotero 数据库不存在')
            hashes = {}
            for p, info in zip(files, before):
                if info:
                    hashes[p.name] = copy_readonly(p, stage / ('source.sqlite' + ('-wal' if p != source else '')), MAX_DB)
            if before != [signature(p) for p in files]:
                fail('来源在读取期间改变，请关闭文献管理器后重试')
            captured = sqlite3.connect(stage / 'source.sqlite', timeout=2)
            target = sqlite3.connect(folder / 'snapshot.sqlite')
            deadline = time.monotonic() + 25
            try:
                captured.execute('PRAGMA query_only=ON')
                captured.execute('PRAGMA trusted_schema=OFF')
                captured.execute('PRAGMA temp_store=MEMORY')
                def progress(status, remaining, total):
                    if time.monotonic() > deadline or total * 4096 > MAX_DB * 4:
                        fail('数据库快照超时或超出大小限制，请缩小来源后重试')
                captured.backup(target, pages=256, progress=progress, sleep=.01)
            finally:
                target.close()
                captured.close()
            return {'sha256': hashes, 'walIncluded': before[1] is not None, 'method': 'stable-readonly-capture-then-sqlite-backup'}
        except ValueError as error:
            if '读取期间改变' not in str(error) or attempt == 2:
                raise
        finally:
            shutil.rmtree(stage)
    fail('无法取得稳定的文献库快照')


REQUIRED = {
    'items': {'itemID', 'itemTypeID', 'libraryID', 'key'},
    'itemTypes': {'itemTypeID', 'typeName'},
    'libraries': {'libraryID', 'type'},
    'collections': {'collectionID', 'collectionName', 'parentCollectionID', 'libraryID', 'key'},
    'collectionItems': {'collectionID', 'itemID'},
    'itemData': {'itemID', 'fieldID', 'valueID'},
    'itemDataValues': {'valueID', 'value'},
    'fields': {'fieldID', 'fieldName'},
    'itemAttachments': {'itemID', 'parentItemID', 'path', 'contentType', 'linkMode'},
    'creators': {'creatorID', 'firstName', 'lastName', 'fieldMode'},
    'itemCreators': {'itemID', 'creatorID', 'creatorTypeID', 'orderIndex'},
    'creatorTypes': {'creatorTypeID', 'creatorType'},
}


def connection(folder):
    p = checked_path(str(folder / 'snapshot.sqlite'))
    db = sqlite3.connect(p.as_uri() + '?mode=ro&immutable=1', uri=True)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA trusted_schema=OFF')
    db.execute('PRAGMA temp_store=MEMORY')
    db.enable_load_extension(False)
    return db


def schema(db):
    tables = {r['name']: r['sql'] or '' for r in db.execute("SELECT name,sql FROM sqlite_master WHERE type='table'")}
    for name, columns in REQUIRED.items():
        if name not in tables or 'VIRTUAL TABLE' in tables[name].upper():
            fail('此 Zotero 数据库结构暂不支持：缺少标准表 ' + name)
        actual = {r['name'] for r in db.execute('PRAGMA table_info("' + name + '")')}
        if not columns.issubset(actual):
            fail('此 Zotero 数据库结构暂不支持：' + name + ' 字段不完整')
    if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
        fail('Zotero 数据库快照校验失败')
    if db.execute('SELECT COUNT(*) FROM items').fetchone()[0] > MAX_ITEMS:
        fail('该来源超过 50000 个条目，请先按项目导出较小的文献集合')
    return tables


def short(value, length=2000):
    return re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', str(value or ''))[:length].strip()


def zotero_index(db):
    tables = schema(db)
    deleted = {r[0] for r in db.execute('SELECT itemID FROM deletedItems')} if 'deletedItems' in tables else set()
    deleted_collections = {r[0] for r in db.execute('SELECT collectionID FROM deletedCollections')} if 'deletedCollections' in tables else set()
    types = {r['itemTypeID']: r['typeName'] for r in db.execute('SELECT itemTypeID,typeName FROM itemTypes')}
    items = {r['itemID']: dict(r) for r in db.execute('SELECT itemID,itemTypeID,libraryID,key FROM items') if r['itemID'] not in deleted}
    attachments = {r['itemID']: dict(r) for r in db.execute('SELECT itemID,parentItemID,path,contentType,linkMode FROM itemAttachments') if r['itemID'] in items}
    top = {i: row for i, row in items.items() if types.get(row['itemTypeID']) not in ('note', 'annotation') and (i not in attachments or attachments[i]['parentItemID'] is None)}
    groups = {r['libraryID']: short(r['name']) for r in db.execute('SELECT libraryID,name FROM groups')} if 'groups' in tables else {}
    libraries = [{'id': str(r['libraryID']), 'name': groups.get(r['libraryID'], '我的文库' if r['type'] == 'user' else '文库 ' + str(r['libraryID'])), 'type': short(r['type'], 40), 'itemCount': sum(i['libraryID'] == r['libraryID'] for i in top.values())} for r in db.execute('SELECT libraryID,type FROM libraries ORDER BY libraryID')]
    collections = {}
    for row in db.execute('SELECT collectionID,collectionName,parentCollectionID,libraryID FROM collections ORDER BY collectionID'):
        if row['collectionID'] in deleted_collections:
            continue
        cid = 'collection:' + str(row['collectionID'])
        collections[cid] = {'id': cid, 'name': short(row['collectionName']), 'parentId': ('collection:' + str(row['parentCollectionID'])) if row['parentCollectionID'] is not None else None, 'libraryId': str(row['libraryID']), '_items': set()}
    for collection in collections.values():
        seen = {collection['id']}
        parent = collection['parentId']
        while parent:
            if parent not in collections or parent in seen or collections[parent]['libraryId'] != collection['libraryId']:
                fail('集合层级不完整或存在循环，请在 Zotero 中检查后重新导入')
            seen.add(parent)
            parent = collections[parent]['parentId']
    for row in db.execute('SELECT collectionID,itemID FROM collectionItems'):
        cid = 'collection:' + str(row['collectionID'])
        iid = row['itemID']
        if iid in attachments and attachments[iid]['parentItemID'] is not None:
            iid = attachments[iid]['parentItemID']
        if cid in collections and iid in top and str(top[iid]['libraryID']) == collections[cid]['libraryId']:
            collections[cid]['_items'].add(iid)
    for library in libraries:
        cid = 'library:' + library['id']
        collections[cid] = {'id': cid, 'name': '整个文库 · ' + library['name'], 'parentId': None, 'libraryId': library['id'], 'virtual': True, '_items': {i for i, row in top.items() if str(row['libraryId'] if 'libraryId' in row else row['libraryID']) == library['id']}}
    return tables, top, items, attachments, libraries, collections


def selected_ids(collections, selection, children):
    if not isinstance(selection, list) or not selection or len(selection) > 10000 or any(not isinstance(i, str) or i not in collections for i in selection):
        fail('请明确选择有效的文献集合；不会默认导入整个文库')
    wanted = set(selection)
    if children:
        for key in collections:
            parent = collections[key]['parentId']
            while parent:
                if parent in wanted:
                    wanted.add(key)
                    break
                parent = collections[parent]['parentId']
    return set().union(*(collections[k]['_items'] for k in wanted))


def public_collections(collections):
    result = []
    for key, value in collections.items():
        result.append({**{k: v for k, v in value.items() if not k.startswith('_')}, 'itemCount': len(value['_items']), 'recursiveItemCount': len(selected_ids(collections, [key], True))})
    return result


def attachment_path(raw, roots, relative_root=None):
    if not isinstance(raw, str) or not raw or '\0' in raw:
        fail('未提供本地 PDF 附件路径')
    if raw.startswith('file:'):
        uri = urlparse(raw)
        if uri.netloc not in ('', 'localhost'):
            fail('不读取远程文件服务器附件')
        raw = unquote(uri.path)
        if '\0' in raw:
            fail('附件路径格式无效')
        if os.name == 'nt' and re.match(r'^/[A-Za-z]:/', raw):
            raw = raw[1:]
    elif re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*://', raw):
        fail('只有网络地址，没有本地 PDF；不会下载附件')
    if os.name != 'nt' and PureWindowsPath(raw).drive:
        fail('该附件使用 Windows 路径；请在当前系统重新选择对应附件目录')
    # Windows drive-relative, device and stream names do not identify a
    # normal local PDF. Check after URI decoding, before touching the disk.
    if os.name == 'nt':
        normalized = raw.replace('\\', '/')
        local = re.sub(r'^[a-zA-Z]:/', '', normalized)
        if normalized.startswith('/') or ':' in local or any(
                part.endswith((' ', '.')) or PureWindowsPath(part).is_reserved()
                for part in local.split('/') if part not in ('.', '..')):
            fail('只允许本地磁盘上的普通 PDF 文件')
    parts = raw.replace('\\', '/').split('/')
    if '..' in parts:
        fail('附件路径包含上级目录跳转，已拒绝')
    p = Path(raw.replace('\\', os.sep))
    if not p.is_absolute():
        if relative_root is None:
            fail('请明确选择本地 PDF 附件目录')
        p = relative_root / p
    if not any(p.is_relative_to(root) for root in roots):
        fail('附件不在所选目录内；请明确选择对应附件根目录')
    if p.suffix.lower() != '.pdf':
        fail('附件不是 PDF，本次仅保留题录')
    return p


def safe_attachment(raw, roots, relative_root=None):
    return str(checked_path(str(attachment_path(raw, roots, relative_root))))


def zotero_linked_base(source, profiles):
    if not profiles:
        return None
    root = Path(profiles)
    config = ConfigParser(interpolation=None)
    try:
        ini = checked_path(str(root / 'profiles.ini'))
        if ini.stat().st_size > 128 * 1024:
            return None
        config.read(ini, encoding='utf-8')
    except (OSError, ValueError, ConfigError):
        return None
    bases = set()
    for name in (name for name in config.sections() if name.startswith('Profile')):
        entry = config[name]
        profile = Path(entry.get('Path', ''))
        if entry.get('IsRelative') == '1':
            profile = root / profile
        try:
            preferences = checked_path(str(profile / 'prefs.js'))
            if preferences.stat().st_size > 4 * 1024 * 1024:
                continue
            values = {key: json.loads(value) for key, value in re.findall(
                r'(?m)^\s*user_pref\("extensions\.zotero\.(dataDir|useDataDir|baseAttachmentPath)",\s*("(?:[^"\\]|\\.)*"|true|false)\);',
                preferences.read_text(encoding='utf-8'))}
            configured = values.get('dataDir')
            data = Path(configured) if values.get('useDataDir') and isinstance(configured, str) else Path.home() / 'Zotero'
            base = values.get('baseAttachmentPath')
            if data.resolve() == source.parent and isinstance(base, str):
                bases.add(str(checked_path(base, directory=True)))
        except (OSError, ValueError):
            continue
    return next(iter(bases)) if len(bases) == 1 else None


def zotero_attachment(raw, key, spec):
    storage = Path(spec['sourcePath']).parent / 'storage'
    linked = Path(spec['linkedFilesRoot']) if spec.get('linkedFilesRoot') else None
    if raw.startswith('storage:'):
        filename = raw.removeprefix('storage:')
        if Path(filename.replace('\\', '/')).is_absolute():
            fail('存储附件路径无效')
        if spec.get('storeScoped'):
            parts = attachment_path(filename, [storage / key], storage / key).relative_to(storage / key).parts
            return {'storagePath': ['storage', key, *parts]}
        return {'path': safe_attachment(filename, [storage / key], storage / key)}
    relative = raw.startswith('attachments:')
    if relative:
        raw = raw.removeprefix('attachments:')
    if spec.get('storeScoped'):
        if linked is None:
            fail('请为 Zotero 关联文件选择 PDF 基准文件夹')
        target = attachment_path(raw, [linked], linked if relative else None)
        return {'storagePath': list(target.relative_to(linked).parts), 'attachmentScope': 'linked'}
    if relative:
        return {'path': safe_attachment(raw, [linked] if linked else [], linked)}
    if spec.get('windowsScoped'):
        # A bibliography can contain arbitrary absolute paths. They confer
        # no right to inspect the file or even check whether it exists.
        if not linked:
            fail('请为 Zotero 关联文件选择 PDF 基准文件夹')
        return {'path': safe_attachment(raw, [linked])}
    # Zotero records an exact absolute path. A missing link stays missing.
    root = Path(raw).anchor or os.sep
    return {'path': safe_attachment(raw, [Path(root)])}


_supplement = re.compile(r'(?<![a-z0-9])(?:supplement\w*|supporting[-_ ]+information|electronic[-_ ]+supplement|si|esm(?:[ _-]*\d+)?|mmc\d+)(?![a-z0-9])|补充材料', re.I)
_body = re.compile(r'(?<![a-z0-9])(?:full[-_ ]*text|main[-_ ]*text|publisher[-_ ]*version|accepted[-_ ]*manuscript)(?![a-z0-9])|正文|全文', re.I)


def zotero_item_details(db, tables, iid, items):
    notes, annotations = [], []
    if 'itemNotes' in tables:
        notes = [{'key': items[row['itemID']]['key'], 'title': short(row['title']), 'html': short(row['note'], 100000)}
                 for row in db.execute('SELECT * FROM itemNotes WHERE parentItemID=? ORDER BY itemID', (iid,)) if row['itemID'] in items]
    if 'itemAnnotations' in tables:
        for row in db.execute('''SELECT * FROM itemAnnotations WHERE parentItemID IN
                 (SELECT itemID FROM itemAttachments WHERE parentItemID=? OR itemID=?) ORDER BY itemID''', (iid,iid)):
            item, parent = items.get(row['itemID']), items.get(row['parentItemID'])
            if not item or not parent or parent['libraryID'] != items[iid]['libraryID']:
                continue
            record = {key: (short(row[key], 100000) if isinstance(row[key], str) else row[key])
                      for key in ('type','authorName','text','comment','color','pageLabel','sortIndex','position','isExternal') if key in row.keys()}
            annotations.append({**record,'key':item['key'],'attachmentKey':parent['key']})
    return notes, annotations


def zotero_candidates(folder, spec, args):
    with connection(folder) as db:
        tables, top, items, attachments, libraries, collections = zotero_index(db)
        chosen = selected_ids(collections, args.get('collectionIds'), args.get('includeChildren') is True)
        if args.get('itemIds') is not None:
            ids = args['itemIds']
            if not isinstance(ids, list) or any(not isinstance(i, str) or not i.isdigit() or int(i) not in chosen for i in ids):
                fail('选定文献不属于当前集合')
            chosen = {int(i) for i in ids}
        ordered = sorted(chosen)
        if args.get('preview'):
            offset = max(0, int(args.get('offset', 0)))
            limit = max(1, min(500, int(args.get('limit', 200))))
            ordered = ordered[offset:offset + limit]
        elif len(ordered) > MAX_IMPORT:
            fail('单次最多导入 10000 条题录或附件，请分批选择集合')
        result = []
        types = dict(db.execute('SELECT itemTypeID,typeName FROM itemTypes'))
        children = {}
        for attachment in attachments.values():
            children.setdefault(attachment['parentItemID'] or attachment['itemID'], []).append(attachment)
        for iid in ordered:
            row = top[iid]
            fields = {r['fieldName']: short(r['value'], 20000 if r['fieldName'] == 'abstractNote' else 2000) for r in db.execute('SELECT f.fieldName,v.value FROM itemData d JOIN fields f ON f.fieldID=d.fieldID JOIN itemDataValues v ON v.valueID=d.valueID WHERE d.itemID=?', (iid,))}
            creators = [{'firstName':short(r['firstName']),'lastName':short(r['lastName']),
                         'role':r['creatorType'],'fieldMode':r['fieldMode']}
                        for r in db.execute('''SELECT c.firstName,c.lastName,c.fieldMode,ct.creatorType FROM itemCreators ic
                            JOIN creators c ON c.creatorID=ic.creatorID JOIN creatorTypes ct ON ct.creatorTypeID=ic.creatorTypeID
                            WHERE ic.itemID=? ORDER BY ic.orderIndex''', (iid,))]
            authors = [author['lastName'] if author['fieldMode'] else (author['firstName']+' '+author['lastName']).strip()
                       for author in creators if author['role'] == 'author']
            year = re.search(r'(?<!\d)(?:1[0-9]{3}|20[0-9]{2})(?!\d)', fields.get('date', ''))
            meta = {'title': fields.get('title') or '未提供标题', 'authors': authors, 'year': year.group() if year else None, 'doi': fields.get('DOI', ''), 'abstract': fields.get('abstractNote', '')}
            if 'itemTags' in tables and 'tags' in tables:
                meta['tags'] = [short(r[0], 200) for r in db.execute('SELECT t.name FROM itemTags it JOIN tags t ON t.tagID=it.tagID WHERE it.itemID=?', (iid,))]
            meta['journal']=fields.get('publicationTitle',fields.get('journalAbbreviation',''))
            for key, field in [('volume','volume'),('issue','issue'),('pages','pages'),('articleNumber','articleNumber'),
                               ('publisher','publisher'),('issn','ISSN')]:
                if fields.get(field):
                    meta[key]=fields[field]
            meta['affiliations']=[fields['university']] if fields.get('university') else []
            paths=[]
            for cid,col in collections.items():
                if col.get('virtual') or iid not in col['_items']:continue
                names=[];seen=set();node=cid
                while node in collections and node not in seen:
                    seen.add(node);names.insert(0,collections[node]['name'].replace('/','／'));node=collections[node]['parentId']
                paths.append('/'.join(names))
            meta['folders']=paths
            local = []
            attached = [(a, items[a['itemID']]) for a in children.get(iid, ()) if items[a['itemID']]['libraryID'] == row['libraryID']]
            source_key = spec['namespace'] + ':' + str(row['libraryID']) + ':' + short(row['key'], 100)
            if not args.get('preview'):
                notes, annotations = zotero_item_details(db, tables, iid, items)
                meta['zotero'] = {'itemKey':row['key'],'libraryID':row['libraryID'],'itemType':types.get(row['itemTypeID'],''),
                                  'fields':fields,'creators':creators,'notes':notes,'annotations':annotations,
                                  'attachments':[{'key':item['key'],'contentType':a['contentType'],'linkMode':a['linkMode'],
                                                  'name':short(re.split(r'[/\\:]',a['path'] or '')[-1],250)}
                                                 for a, item in attached]}
            # Non-PDF web snapshots are not interpreted as PDF failures.
            attached = [(a, item) for a, item in attached if a['contentType'] == 'application/pdf' or str(a['path'] or '').lower().endswith('.pdf')]
            for a, item in attached:
                raw = a['path'] or ''
                name = short(re.split(r'[/\\:]',raw)[-1], 250)
                title = db.execute('''SELECT v.value FROM itemData d JOIN fields f ON f.fieldID=d.fieldID
                    JOIN itemDataValues v ON v.valueID=d.valueID WHERE d.itemID=? AND f.fieldName='title' ''', (a['itemID'],)).fetchone()
                label = short(title[0]) if title else ''
                role = 'si' if _supplement.search(label+' '+name) else 'main' if _body.search(label+' '+name) else 'pdf'
                candidate = {'sourceType':'zotero','sourceKey':source_key+':'+short(item['key'],100),
                             'zoteroItemKey':source_key,'zoteroAttachmentRole':role,'attachmentName':name,
                             'attachmentTitle':label,'sourceLabel':label or name or spec['label'],'metadata':meta,'_itemId':str(iid)}
                if spec.get('windowsScoped'):
                    candidate['_scope'] = 'storage' if raw.startswith('storage:') else 'linked'
                try:
                    key = str(item['key'])
                    if not re.fullmatch(r'[A-Za-z0-9]{8}', key):
                        fail('Zotero 附件标识无效')
                    candidate.update(zotero_attachment(raw,key,spec))
                    if 'storagePath' in candidate:
                        candidate['attachmentRef'] = hashlib.sha256(candidate['sourceKey'].encode()).hexdigest()
                except (ValueError, OSError) as error:
                    candidate.update(status='missing', error=short(str(error), 500))
                local.append(candidate)
            if not local:
                local = [{'sourceType':'zotero','sourceKey':source_key,'zoteroMain':True,'metadata':meta,'sourceLabel':spec['label'],
                          'status':'metadata_only','_itemId':str(iid)}]
            result.extend(local)
        return result, len(chosen)


def ris_records(file):
    raw = file.read_bytes()
    if len(raw) > MAX_RIS:
        fail('RIS 文件超过 32 MB')
    try:
        text = raw.decode('utf-16' if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else 'utf-8-sig')
    except UnicodeError:
        fail('RIS 编码不是 UTF-8/UTF-16；请在 EndNote 中重新导出 Unicode 文本')
    records = []
    current = None
    tag = None
    for line in text.splitlines():
        match = re.match(r'^([A-Z0-9]{2})  - ?(.*)$', line)
        if match:
            tag, value = match.groups()
            if tag == 'TY':
                if current is not None:
                    fail('RIS 记录缺少 ER 结束标记')
                current = {'TY': [value]}
            elif tag == 'ER':
                if current is None:
                    fail('RIS 结束标记没有对应记录')
                records.append(current)
                current = None
                if len(records) > MAX_ITEMS:
                    fail('RIS 超过 50000 条记录，请分批导出')
            elif current is not None:
                current.setdefault(tag, []).append(short(value, 20000))
            elif line.strip():
                fail('RIS 记录必须以 TY 开始')
        elif current is not None and tag and line.strip():
            current[tag][-1] = short(current[tag][-1] + '\n' + line.strip(), 20000)
        elif line.strip():
            fail('该文件不是有效 RIS；请选择 RefMan (RIS) 导出文件')
    if current is not None or not records:
        fail('RIS 未完整结束或没有文献记录')
    return records


def ris_candidates(folder, spec, args):
    records = ris_records(folder / 'source.ris')
    if args.get('collectionIds') != ['ris:export']:
        fail('请选择已导出的 RIS 集合')
    chosen = list(range(len(records)))
    if args.get('itemIds') is not None:
        ids = args['itemIds']
        if not isinstance(ids, list) or any(not isinstance(i, str) or not i.isdigit() or int(i) >= len(records) for i in ids):
            fail('选定文献不属于该 RIS 文件')
        chosen = sorted({int(i) for i in ids})
    total = len(chosen)
    if args.get('preview'):
        offset = max(0, int(args.get('offset', 0)))
        chosen = chosen[offset:offset + max(1, min(500, int(args.get('limit', 200))))]
    elif total > MAX_IMPORT:
            fail('单次最多导入 10000 条题录或附件，请分批选择')
    result = []
    for i in chosen:
        r = records[i]
        one = lambda *keys: next((r[k][0] for k in keys if r.get(k)), '')
        meta = {'title': one('TI', 'T1', 'CT') or '未提供标题', 'authors': r.get('AU', r.get('A1', [])), 'doi': one('DO'), 'abstract': one('AB', 'N2'), 'tags': r.get('KW', [])}
        year = re.search(r'(?<!\d)(?:1[0-9]{3}|20[0-9]{2})(?!\d)', one('PY', 'Y1', 'DA'))
        meta['year'] = year.group() if year else None
        identity = one('ID', 'DO') or hashlib.sha256(json.dumps(meta, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
        key = spec['namespace'] + ':' + hashlib.sha256(identity.encode()).hexdigest()[:24]
        base = {'sourceType': 'endnote_ris', 'sourceKey': key, 'sourceLabel': spec['label'], 'metadata': meta, '_itemId': str(i)}
        links = list(dict.fromkeys(r.get('L1', []) + r.get('L2', [])))
        if not links:
            result.append({**base, 'status': 'metadata_only'})
        for link in links:
            candidate = {**base, 'sourceKey': key + ':' + hashlib.sha256(link.encode()).hexdigest()[:16]}
            if spec.get('windowsScoped'):
                candidate['_scope'] = 'linked'
                candidate['attachmentName'] = short(re.split(r'[/\\:]', link)[-1], 250)
            try:
                raw = unquote(link[len('internal-pdf://'):]) if link.startswith('internal-pdf://') else link
                root = Path(spec['attachmentsRoot']) if spec.get('attachmentsRoot') else None
                target = attachment_path(raw, [root] if root else [], root)
                if spec.get('storeScoped'):
                    parts = list(target.relative_to(root).parts)
                    if not parts or len(parts) > 20:
                        fail('附件路径格式无效')
                    candidate['attachmentRef'] = hashlib.sha256(candidate['sourceKey'].encode()).hexdigest()
                    candidate['storagePath'] = parts
                else:
                    candidate['path'] = str(checked_path(str(target)))
            except (ValueError, OSError) as error:
                candidate.update(status='missing', error=short(str(error), 500))
            result.append(candidate)
    return result, total


def preview(args):
    source = zotero_database(args.get('path')) if args.get('kind') == 'zotero' else checked_path(args.get('path'))
    folder = Path(args['cache'])
    spec = {'kind': args.get('kind'), 'sourcePath': str(source), 'label': source.name, 'namespace': args.get('kind', '') + ':' + hashlib.sha256(str(source).encode()).hexdigest()[:20]}
    if args.get('windowsScoped') is True:
        spec['windowsScoped'] = True
    if args.get('storeScoped') is True:
        namespace = args.get('sourceNamespace','')
        if spec['kind'] == 'zotero' or namespace:
            if not isinstance(namespace, str) or not re.fullmatch(r'[0-9a-f]{20}',namespace):
                fail('所选文献来源标识无效')
            spec['namespace'] = spec['kind'] + ':' + namespace
        spec['storeScoped'] = True
    for field in ['attachmentsRoot', 'linkedFilesRoot']:
        if args.get(field):
            if spec.get('storeScoped'):
                # The worker only plans relative paths. The native process
                # opens them under the directory chosen in the system panel.
                value = args[field]
                if not isinstance(value, str) or '\0' in value or not Path(value).is_absolute() or '..' in Path(value).parts:
                    fail('请选择有效的附件目录')
                spec[field] = str(Path(value))
            else:
                spec[field] = str(checked_path(args[field], directory=True))
    if spec['kind'] == 'zotero' and not spec.get('storeScoped') and not spec.get('windowsScoped') and not spec.get('linkedFilesRoot'):
        base = zotero_linked_base(source, args.get('zoteroProfilesRoot'))
        if base:
            spec['linkedFilesRoot'] = base
    folder.mkdir(parents=True, exist_ok=False)
    try:
        if spec['kind'] == 'zotero':
            spec['snapshot'] = sqlite_snapshot(source, folder)
            with connection(folder) as db:
                _, _, _, _, libraries, collections = zotero_index(db)
                result = {'libraries': libraries, 'collections': public_collections(collections), 'warnings': [],
                          'linkedFilesRoot':spec.get('linkedFilesRoot')}
        elif spec['kind'] == 'endnote_ris':
            if source.suffix.lower() not in ('.ris', '.txt'):
                fail('EndNote 仅支持已导出的 RIS/TXT；不直接读取 .enl 专有文库')
            spec['snapshot'] = {'sha256': copy_readonly(source, folder / 'source.ris', MAX_RIS), 'method': 'readonly-ris-copy'}
            count = len(ris_records(folder / 'source.ris'))
            result = {'libraries': [{'id': 'ris', 'name': source.stem, 'type': 'export', 'itemCount': count}], 'collections': [{'id': 'ris:export', 'name': '已导出 RIS · ' + source.stem, 'parentId': None, 'libraryId': 'ris', 'itemCount': count, 'recursiveItemCount': count}], 'warnings': ['请先在 EndNote 中选择目标组，导出 RefMan (RIS)。RIS 不恢复 EndNote 的组层级；仅匹配明确的本地 PDF 链接，不下载网络附件。']}
        else:
            fail('不支持的文献来源类型')
        (folder / 'source.json').write_text(json.dumps(spec, ensure_ascii=False), encoding='utf-8')
        if spec.get('windowsScoped'):
            result['windowsScoped'] = True
        return {'kind': spec['kind'], 'label': spec['label'], 'readOnly': True, **result}
    except BaseException:
        shutil.rmtree(folder)
        raise


def select(args):
    folder = Path(args['cache'])
    spec = json.loads(checked_path(str(folder / 'source.json')).read_text(encoding='utf-8'))
    function = zotero_candidates if spec['kind'] == 'zotero' else ris_candidates
    candidates, total = function(folder, spec, args)
    review = args.get('windowsReview') is True and spec.get('windowsScoped')
    version = {}
    if not args.get('preview') and len(candidates) > MAX_IMPORT:
        fail('单次最多导入 10000 条题录或附件，请分批选择集合')
    if spec.get('windowsScoped') and not args.get('preview'):
        # Bind confirmation to these paths, identities and revisions in this
        # immutable snapshot. Never return absolute attachment paths to the UI.
        digest = hashlib.sha256()
        for row in candidates:
            file = Path(row['path']) if row.get('path') else None
            stamp = signature(checked_path(str(file))) if file else None
            digest.update(json.dumps([row['sourceKey'], row.get('path'), stamp, row.get('status')]).encode())
        version['revision'] = digest.hexdigest()
    if not args.get('preview') and not review:
        return {**version, 'candidates': [{k: v for k, v in row.items() if not k.startswith('_')} for row in candidates], 'total': total, 'warnings': []}
    items = {}
    for row in candidates:
        iid = row['_itemId']
        meta = row['metadata']
        if spec.get('windowsScoped'):
            meta = {'title': short(meta.get('title'), 500), 'doi': short(meta.get('doi'), 200)}
        item = items.setdefault(iid, {'id': iid, **meta, 'pdfCount': 0, 'status': 'metadata_only', 'errors': []})
        if spec.get('windowsScoped') and row.get('_scope'):
            item.setdefault('attachments', []).append({
                'name': short(row.get('attachmentName'), 250), 'scope': row['_scope'],
                'available': bool(row.get('path'))})
        if row.get('path') or row.get('attachmentRef'):
            item['pdfCount'] += 1
        if row.get('error'):
            item['errors'].append('附件不可用或未经授权' if spec.get('windowsScoped') else row['error'])
        item['status'] = 'ready' if item['pdfCount'] else 'missing' if item['errors'] else 'metadata_only'
    return {**version, 'items': list(items.values()), 'total': total, 'warnings': []}


def main(request):
    method, args = request.get('method'), request.get('args', {})
    if method == 'preview':
        return preview(args)
    if method == 'items':
        return select({**args, 'preview': True})
    if method == 'windows_review':
        return select({**args, 'windowsReview': True})
    if method == 'candidates':
        return select({**args, 'preview': False})
    fail('不支持的文献来源操作')


if __name__ == '__main__':
    try:
        request = json.loads(sys.stdin.buffer.read(1024 * 1024))
        print(json.dumps({'ok': True, 'result': main(request)}, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': short(str(error), 1000)}, ensure_ascii=False))
        sys.exit(1)
