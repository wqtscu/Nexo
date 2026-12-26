"""Synthetic source fixtures only; never discovers or opens a user's library."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import runpy
import sqlite3
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
FOLDER = Path(sys.argv[1]).resolve()
FOLDER.mkdir(parents=True, exist_ok=True)
loader = importlib.util.spec_from_file_location('literature_sources', ROOT / 'backend/literature_sources.py')
sources = importlib.util.module_from_spec(loader)
loader.loader.exec_module(sources)
make_pdf = runpy.run_path(str(Path(__file__).with_name('literature-fixtures.py')))['make_pdf']
counter = 0

def bibliography_pdf():
    from pypdf import PdfWriter, PdfReader
    from pypdf.xmp import XmpInformation
    template = FOLDER/'front-source-paper.pdf'
    make_pdf(template, ['Journal of Synthetic Materials (2025) 14(2):51–69\n'
                        'https://doi.org/10.5072/synthetic.paper\n'
                        'Abstract\nThis is a reproducible synthetic fixture.'], 'Typesetter working title')
    writer = PdfWriter(clone_from=PdfReader(template))
    xmp = XmpInformation.create()
    xmp.dc_title = {'x-default':'Verified publication title'}
    xmp.dc_creator = ['Ada Example','Qitai Fixture']
    xmp.dc_publisher = ['Synthetic Press']
    writer.xmp_metadata = xmp
    with (FOLDER/'metadata-paper.pdf').open('wb') as stream:
        writer.write(stream)

bibliography_pdf()


def cache():
    global counter
    counter += 1
    return str(FOLDER / ('preview-' + str(counter)))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fixture():
    folder = FOLDER / 'synthetic-zotero'
    folder.mkdir()
    database = folder / 'zotero.sqlite'
    db = sqlite3.connect(database)
    # Minimal independently written schema: no upstream implementation copied.
    definitions = {
        'items': 'itemID INTEGER PRIMARY KEY, itemTypeID INT, libraryID INT, key TEXT',
        'itemTypes': 'itemTypeID INT, typeName TEXT',
        'libraries': 'libraryID INT, type TEXT',
        'collections': 'collectionID INT, collectionName TEXT, parentCollectionID INT, libraryID INT, key TEXT',
        'collectionItems': 'collectionID INT, itemID INT',
        'itemData': 'itemID INT, fieldID INT, valueID INT',
        'itemDataValues': 'valueID INTEGER PRIMARY KEY, value TEXT',
        'fields': 'fieldID INT, fieldName TEXT',
        'itemAttachments': 'itemID INT, parentItemID INT, path TEXT, contentType TEXT, linkMode INT',
        'creators': 'creatorID INT, firstName TEXT, lastName TEXT, fieldMode INT',
        'itemCreators': 'itemID INT, creatorID INT, creatorTypeID INT, orderIndex INT',
        'creatorTypes': 'creatorTypeID INT, creatorType TEXT',
        'groups': 'libraryID INT, name TEXT',
        'deletedItems': 'itemID INT',
        'deletedCollections': 'collectionID INT',
        'tags': 'tagID INT, name TEXT',
        'itemTags': 'itemID INT, tagID INT',
        'itemNotes': 'itemID INT, parentItemID INT, title TEXT, note TEXT',
        'itemAnnotations': 'itemID INT, parentItemID INT, type INT, text TEXT, comment TEXT, pageLabel TEXT, position TEXT',
    }
    for name, columns in definitions.items():
        db.execute('CREATE TABLE ' + name + '(' + columns + ')')
    db.executemany('INSERT INTO itemTypes VALUES(?,?)', [(1, 'journalArticle'), (2, 'attachment'), (3, 'note'), (4, 'annotation')])
    db.executemany('INSERT INTO libraries VALUES(?,?)', [(1, 'user'), (2, 'group')])
    db.execute("INSERT INTO groups VALUES(2,'Synthetic group library')")
    db.executemany('INSERT INTO collections VALUES(?,?,?,?,?)', [(10, 'Project A', None, 1, 'COLLECTA'), (11, 'Child A', 10, 1, 'COLLECTB'), (20, 'Project B', None, 2, 'COLLECTC')])
    db.executemany('INSERT INTO items VALUES(?,?,?,?)', [(1,1,1,'ARTICLEA'),(2,1,1,'ARTICLEB'),(3,1,2,'ARTICLEC'),(4,1,1,'DELETEDA'),(5,3,1,'NOTEA001')])
    db.execute('INSERT INTO deletedItems VALUES(4)')
    db.executemany('INSERT INTO collectionItems VALUES(?,?)', [(10,1),(10,4),(10,5),(11,2),(20,3)])
    db.executemany('INSERT INTO fields VALUES(?,?)', [(1,'title'),(2,'date'),(3,'DOI'),(4,'abstractNote'),(5,'volume'),(6,'pages'),(7,'extra')])
    values = [(1,1,'Synthetic battery 电池 study'),(1,2,'2025-02-03'),(1,3,'10.example/synthetic-a'),(1,4,'Only synthetic data.'),(2,1,'Missing synthetic PDF'),(3,1,'Group-only title'),
              (1,5,'12'),(1,6,'41–48'),(1,7,'Status: accepted'),(10,1,'Full Text PDF'),(11,1,'Supporting Information')]
    for vid, (iid, field, value) in enumerate(values,1):
        db.execute('INSERT INTO itemDataValues VALUES(?,?)', (vid,value))
        db.execute('INSERT INTO itemData VALUES(?,?,?)', (iid,field,vid))
    db.executemany('INSERT INTO creators VALUES(?,?,?,?)', [(1,'Ada','Example',0),(2,'','Synthetic Lab',1),(3,'Editor','Person',0)])
    db.executemany('INSERT INTO creatorTypes VALUES(?,?)', [(1,'author'),(2,'editor')])
    db.executemany('INSERT INTO itemCreators VALUES(?,?,?,?)', [(1,1,1,0),(1,2,1,1),(1,3,2,2)])
    db.execute("INSERT INTO tags VALUES(1,'synthetic-tag')")
    db.execute('INSERT INTO itemTags VALUES(1,1)')
    storage = folder / 'storage'
    for key in ['PDFGOOD1','PDFGOOD2','PDFMISS1','PDFTRAV1','PDFLINK1','PDFWINS1','PDFRELA1','PDFNET01']:
        (storage / key).mkdir(parents=True)
    make_pdf(storage / 'PDFGOOD1' / 'paper.pdf', ['Synthetic battery evidence. 电池本地索引。'])
    make_pdf(storage / 'PDFGOOD2' / 'supporting-information.pdf', ['Second synthetic appendix.'])
    external = FOLDER / 'explicit-linked'
    external.mkdir()
    make_pdf(external / 'linked.pdf', ['Synthetic explicitly linked file.'])
    (storage / 'PDFLINK1' / 'link.pdf').symlink_to(external / 'linked.pdf')
    entries = [(10,1,'PDFGOOD1','storage:paper.pdf'),(11,1,'PDFGOOD2','storage:supporting-information.pdf'),(12,2,'PDFMISS1','storage:absent.pdf'),(13,1,'PDFTRAV1','storage:../../escape.pdf'),(14,1,'PDFLINK1','storage:link.pdf'),(15,1,'PDFWINS1','C:\\Users\\Synthetic\\paper.pdf'),(16,1,'PDFRELA1','attachments:linked.pdf'),(17,1,'PDFNET01','https://example.invalid/paper.pdf')]
    for iid, parent, key, filename in entries:
        db.execute('INSERT INTO items VALUES(?,?,?,?)',(iid,2,1,key))
        db.execute('INSERT INTO itemAttachments VALUES(?,?,?,?,?)',(iid,parent,filename,'application/pdf',0))
    db.execute("INSERT INTO itemNotes VALUES(5,1,'Lab note','<p>Record held locally.</p>')")
    db.execute("INSERT INTO items VALUES(21,4,1,'ANNOT001')")
    db.execute("INSERT INTO itemAnnotations VALUES(21,11,1,'Appendix passage','Read SI','1','{}')")
    db.commit()
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA wal_autocheckpoint=0')
    db.execute('INSERT INTO items VALUES(20,1,1,\'WALONLY1\')')
    db.execute('INSERT INTO collectionItems VALUES(11,20)')
    db.execute("INSERT INTO itemDataValues VALUES(100,'Committed only in WAL')")
    db.execute('INSERT INTO itemData VALUES(20,1,100)')
    db.commit()
    return db, database, external


DB, DATABASE, LINKED = fixture()
RIS = FOLDER / 'exported-group.ris'
RIS.write_text('TY  - JOUR\nID  - example-1\nTI  - Synthetic RIS paper\nAU  - Example, Ada\nPY  - 2024/03/02\nDO  - 10.example/ris\nL1  - internal-pdf://linked.pdf\nER  - \nTY  - JOUR\nTI  - Citation only\nAB  - First line\n  continuation line\nER  - \nTY  - JOUR\nTI  - Unsafe attachment\nL1  - ../outside.pdf\nER  - \nTY  - JOUR\nTI  - Online only\nL1  - https://example.invalid/paper.pdf\nER  - \n',encoding='utf-8')


class SourceTests(unittest.TestCase):
    def zotero(self, **extra):
        target = cache()
        result = sources.preview({'kind':'zotero','path':str(DATABASE),'cache':target,**extra})
        return target,result

    def test_wal_snapshot_keeps_source_bytes_and_collection_boundaries(self):
        original = {str(p):digest(p) for p in [DATABASE,Path(str(DATABASE)+'-wal'),Path(str(DATABASE)+'-shm')]}
        target,result = self.zotero()
        self.assertEqual(len(result['libraries']),2)
        collection = next(c for c in result['collections'] if c['id']=='collection:10')
        self.assertEqual((collection['itemCount'],collection['recursiveItemCount']),(1,3))
        direct = sources.select({'cache':target,'collectionIds':['collection:10'],'preview':True})
        self.assertEqual([r['id'] for r in direct['items']],['1'])
        nested = sources.select({'cache':target,'collectionIds':['collection:10'],'includeChildren':True,'preview':True})
        self.assertEqual([r['id'] for r in nested['items']],['1','2','20'])
        self.assertEqual(nested['items'][-1]['title'],'Committed only in WAL')
        self.assertFalse(any(r['title']=='Group-only title' for r in nested['items']))
        self.assertEqual(original,{p:digest(Path(p)) for p in original})
        spec=json.loads((Path(target)/'source.json').read_text())
        self.assertTrue(spec['snapshot']['walIncluded'])
        self.assertEqual(spec['snapshot']['method'],'stable-readonly-capture-then-sqlite-backup')
        self.assertFalse((Path(target)/'snapshot.sqlite-wal').exists())
        directory_cache = cache()
        directory_result = sources.preview({'kind':'zotero','path':str(DATABASE.parent),'cache':directory_cache})
        directory_spec = json.loads((Path(directory_cache)/'source.json').read_text())
        self.assertEqual(directory_result, result)
        self.assertEqual(directory_spec['namespace'], spec['namespace'])
        self.assertEqual(directory_spec['sourcePath'], str(DATABASE))
        self.assertEqual(sources.select({'cache':directory_cache,'collectionIds':['collection:10'],'includeChildren':True,'preview':True}), nested)
        self.assertEqual(original,{p:digest(Path(p)) for p in original})

    def test_attachments_authors_metadata_and_path_scope(self):
        target,_=self.zotero(linkedFilesRoot=str(LINKED))
        result=sources.select({'cache':target,'collectionIds':['collection:10']})
        candidates=result['candidates'];good=[c for c in candidates if c.get('path')]
        self.assertEqual(len(good),3)
        self.assertEqual(len({c['sourceKey'] for c in candidates}),len(candidates))
        self.assertEqual(candidates[0]['metadata']['authors'],['Ada Example','Synthetic Lab'])
        self.assertEqual(candidates[0]['metadata']['year'],'2025')
        self.assertEqual(candidates[0]['metadata']['tags'],['synthetic-tag'])
        details = candidates[0]['metadata']['zotero']
        self.assertEqual(details['fields']['pages'],'41–48')
        self.assertEqual(details['creators'][2]['role'],'editor')
        self.assertEqual(details['notes'][0]['html'],'<p>Record held locally.</p>')
        self.assertEqual(details['annotations'][0]['attachmentKey'],'PDFGOOD2')
        self.assertEqual([c['zoteroAttachmentRole'] for c in good],['main','si','pdf'])
        self.assertEqual(sources.zotero_attachment(str(LINKED/'linked.pdf'),'PDFRELA1',{'sourcePath':str(DATABASE)})['path'],str(LINKED/'linked.pdf'))
        store_plan=sources.zotero_attachment('attachments:linked.pdf','PDFRELA1',{
            'sourcePath':str(DATABASE),'storeScoped':True,'linkedFilesRoot':str(LINKED)})
        self.assertEqual(store_plan,{'attachmentScope':'linked','storagePath':['linked.pdf']})
        profile = FOLDER/'test-profiles'
        profile.mkdir()
        (profile/'profiles.ini').write_text('[Profile0]\nPath=one\nIsRelative=1\n')
        (profile/'one').mkdir()
        preferences = {'dataDir':str(DATABASE.parent),'useDataDir':True,'baseAttachmentPath':str(LINKED)}
        (profile/'one'/'prefs.js').write_text('\n'.join(f'user_pref("extensions.zotero.{key}", {json.dumps(value)});' for key,value in preferences.items()))
        auto,_=self.zotero(zoteroProfilesRoot=str(profile))
        self.assertEqual(len([c for c in sources.select({'cache':auto,'collectionIds':['collection:10']})['candidates'] if c.get('path')]),3)
        errors=' '.join(c.get('error','') for c in candidates)
        self.assertIn('上级目录',errors);self.assertIn('符号链接',errors);self.assertIn('Windows',errors);self.assertIn('不会下载',errors)
        missing=sources.select({'cache':target,'collectionIds':['collection:11'],'itemIds':['2']})['candidates']
        self.assertEqual(missing[0]['status'],'missing');self.assertNotIn('path',missing[0])
        with self.assertRaisesRegex(ValueError,'当前集合'):
            sources.select({'cache':target,'collectionIds':['collection:10'],'itemIds':['3']})
        with self.assertRaisesRegex(ValueError,'明确选择'):
            sources.select({'cache':target,'collectionIds':[]})

    def test_metadata_only_and_paginated_items(self):
        target,_=self.zotero()
        result=sources.select({'cache':target,'collectionIds':['library:1'],'preview':True,'offset':1,'limit':1})
        self.assertEqual(result['total'],3);self.assertEqual(len(result['items']),1)
        group=sources.select({'cache':target,'collectionIds':['library:2']})['candidates']
        self.assertEqual(len(group),1);self.assertEqual(group[0]['status'],'metadata_only')

    def test_ris_explicit_group_unicode_links_and_source_hash(self):
        before=digest(RIS);pdf_before=digest(LINKED/'linked.pdf');target=cache()
        result=sources.preview({'kind':'endnote_ris','path':str(RIS),'attachmentsRoot':str(LINKED),'cache':target})
        self.assertEqual(result['collections'][0]['itemCount'],4)
        candidates=sources.select({'cache':target,'collectionIds':['ris:export']})['candidates']
        self.assertEqual(candidates[0]['path'],str(LINKED/'linked.pdf'))
        self.assertEqual(candidates[0]['metadata']['year'],'2024')
        self.assertEqual(candidates[1]['status'],'metadata_only')
        self.assertIn('continuation',candidates[1]['metadata']['abstract'])
        self.assertEqual(candidates[2]['status'],'missing');self.assertEqual(candidates[3]['status'],'missing')
        self.assertEqual(before,digest(RIS));self.assertEqual(pdf_before,digest(LINKED/'linked.pdf'))
        again=sources.select({'cache':target,'collectionIds':['ris:export']})['candidates']
        self.assertEqual([c['sourceKey'] for c in candidates],[c['sourceKey'] for c in again])

    def test_unknown_schema_links_and_incomplete_ris_are_rejected(self):
        empty = FOLDER/'empty-directory';empty.mkdir()
        with self.assertRaisesRegex(ValueError,'没有 zotero.sqlite'):
            sources.preview({'kind':'zotero','path':str(empty),'cache':cache()})
        link_folder = FOLDER/'linked-directory';link_folder.symlink_to(DATABASE.parent, target_is_directory=True)
        with self.assertRaisesRegex(ValueError,'符号链接'):
            sources.preview({'kind':'zotero','path':str(link_folder),'cache':cache()})
        (empty/'zotero.sqlite').symlink_to(DATABASE)
        with self.assertRaisesRegex(ValueError,'符号链接'):
            sources.preview({'kind':'zotero','path':str(empty),'cache':cache()})
        alien=FOLDER/'unknown.sqlite';connection=sqlite3.connect(alien);connection.execute('CREATE TABLE foo(x)');connection.commit();connection.close()
        with self.assertRaisesRegex(ValueError,'结构暂不支持'):
            sources.preview({'kind':'zotero','path':str(alien),'cache':cache()})
        link=FOLDER/'source-link.ris';link.symlink_to(RIS)
        with self.assertRaisesRegex(ValueError,'符号链接'):
            sources.preview({'kind':'endnote_ris','path':str(link),'cache':cache()})
        incomplete=FOLDER/'incomplete.ris';incomplete.write_text('TY  - JOUR\nTI  - unfinished\n')
        with self.assertRaisesRegex(ValueError,'未完整'):
            sources.preview({'kind':'endnote_ris','path':str(incomplete),'cache':cache()})
        enl=FOLDER/'not-supported.enl';enl.write_bytes(b'No proprietary reader')
        with self.assertRaisesRegex(ValueError,'不直接读取'):
            sources.preview({'kind':'endnote_ris','path':str(enl),'cache':cache()})

    def test_snapshot_survives_later_source_changes(self):
        target,_=self.zotero()
        DB.execute("UPDATE itemDataValues SET value='Changed after preview' WHERE valueID=1");DB.commit()
        result=sources.select({'cache':target,'collectionIds':['collection:10'],'preview':True})
        self.assertEqual(result['items'][0]['title'],'Synthetic battery 电池 study')
        DB.execute("UPDATE itemDataValues SET value='Synthetic battery 电池 study' WHERE valueID=1");DB.commit()


suite=unittest.defaultTestLoader.loadTestsFromTestCase(SourceTests)
result=unittest.TextTestRunner(verbosity=2).run(suite)
native_probe=os.environ.get('NEXO_ZOTERO_PROBE')
if native_probe:
    tracked=[DATABASE,Path(str(DATABASE)+'-wal'),Path(str(DATABASE)+'-shm')]
    before={p:digest(p) for p in tracked}
    with sqlite3.connect(DATABASE.as_uri()+'?immutable=1',uri=True) as main_only:
        assert main_only.execute('SELECT count(*) FROM items WHERE itemID=20').fetchone()[0]==0
    store_root=FOLDER/'store-root'
    source=subprocess.check_output([native_probe,'capture',str(DATABASE.parent),str(store_root)],text=True).strip()
    assert before=={p:digest(p) for p in tracked}
    assert digest(Path(source+'-wal'))==before[tracked[1]]
    (FOLDER/'native-capture.json').write_text(json.dumps({'path':source,'root':str(store_root),'stableWal':True,
        'originalBytesUnchanged':True,'walOnlyTitleAbsentFromMain':True}),encoding='utf-8')
DB.close()
(FOLDER/'manifest.json').write_text(json.dumps({'database':str(DATABASE),'ris':str(RIS),'linkedRoot':str(LINKED),'pdf':str(LINKED/'linked.pdf'),'pythonTests':result.testsRun,'passed':result.wasSuccessful(),'syntheticOnly':True}),encoding='utf-8')
sys.exit(0 if result.wasSuccessful() else 1)
