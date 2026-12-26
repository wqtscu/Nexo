"""100-paper fixture: whole-collection counts, provenance and safe CSV export."""
import json
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'backend'))
from literature_store import Store

class AnalyticsTest(unittest.TestCase):
    def setUp(self):
        self.root=Path(tempfile.mkdtemp(prefix='analytics-',dir=ROOT/'build'))
        self.store=Store(self.root)
        self.pid=self.store.projectCreate({'name':'Synthetic 100-paper collection'})['project']['id']
        for i in range(100):
            self.add(str(i),{'doi':f'10.1234/paper-{i}','year':2020+i%5,'journal':'Materials A' if i<60 else 'Materials B','authors':['Author A','Author A',f'Author {i%5}'],'affiliations':['Institute A'],'folders':['Corrosion/Alloys'] if i<40 else ['Battery']},pdf=i<70)
        for i in range(5):self.add('si'+str(i),{'parentDocumentId':str(i),'attachmentRole':'si'},pdf=True)
        self.add('duplicate',{'doi':'https://doi.org/10.1234/PAPER-1','year':2021,'journal':'Materials A','authors':['Author A','Author 1'],'affiliations':['Institute A']})
        self.add('historical',{'doi':'10.1234/history'},source=False)
    def tearDown(self):
        self.store.db.close();shutil.rmtree(self.root)
    def add(self,key,meta,pdf=False,source=True):
        with self.store.db:
            self.store.db.execute('INSERT INTO documents(id,project_id,sha256,managed_path,title,metadata_json,status,page_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',(key,self.pid,key,'managed/'+key+'.pdf' if pdf else None,'Synthetic '+key,json.dumps(meta),'indexed' if pdf else 'metadata_only',8 if pdf else 0,'2026-01-01','2026-01-01'))
            if source:self.store.db.execute('INSERT INTO sources VALUES(?,?,?,?,?,?,?)',(self.pid,key,None,'synthetic','Synthetic test',key,'2026-01-01'))
    def test_all_100_papers_not_first_page(self):
        self.assertEqual(len(self.store.documents({'projectId':self.pid,'limit':50})['items']),50)
        start=time.monotonic();result=self.store.analytics({'projectId':self.pid})
        self.assertEqual((result['paperCount'],result['recordCount'],result['attachmentCount'],result['duplicateRecords']),(100,101,5,1))
        self.assertEqual((result['fullTextCount'],result['indexedCount'],result['missingFullTextCount']),(70,70,30))
        self.assertEqual([item['count'] for item in result['years']],[20]*5)
        self.assertEqual([item['count'] for item in result['journals']],[60,40])
        self.assertEqual(result['authors'][0]['count'],100)
        self.assertEqual(result['institutions'][0]['count'],100)
        self.assertLess(time.monotonic()-start,1.0)
    def test_folder_chart_drilldown_and_project_isolation(self):
        result=self.store.analytics({'projectId':self.pid,'folder':'Corrosion'})
        self.assertEqual(result['paperCount'],40)
        docs=self.store.documents({'projectId':self.pid,'folder':'Corrosion','facet':{'field':'year','value':'2022'}})
        self.assertEqual(docs['total'],8)
        self.assertEqual(self.store.documents({'projectId':self.pid,'facet':{'field':'coverage','value':'missing'}})['total'],30)
        self.assertEqual(self.store.documents({'projectId':self.pid,'facet':{'field':'journal','value':'Materials A'}})['total'],60)
        other=self.store.projectCreate({'name':'Empty collection'})['project']['id']
        self.assertEqual(self.store.analytics({'projectId':other})['paperCount'],0)
        with self.assertRaises(ValueError):self.store.documents({'projectId':self.pid,'facet':{'field':"year') OR 1=1 --",'value':'2022'}})
    def test_missing_metadata_and_formula_injection(self):
        self.add('unknown',{'journal':'=HYPERLINK("https://example.invalid")'})
        report=self.store.analytics({'projectId':self.pid,'exportCSV':True})
        self.assertEqual(report['paperCount'],101)
        self.assertEqual(report['missingYearCount'],1)
        self.assertIn("'=HYPERLINK",report['csv'])
        self.assertNotIn('https://doi.org/',report['csv'])
    def test_normalized_facets_match_chart_and_exclude_supplementary_files(self):
        self.add('normalized',{'journal':'<b>New &amp; Old</b>  Journal','authors':[' A  B '],'affiliations':['<i>Institute C</i>']})
        self.add('si-normalized',{'parentDocumentId':'normalized','year':2020,'journal':'<b>New &amp; Old</b>  Journal'})
        report=self.store.analytics({'projectId':self.pid})
        for key in ['years','journals','authors','institutions']:
            for item in report[key]:
                selected=self.store.documents({'projectId':self.pid,'facet':{'field':item['field'],'value':item['value']}})
                self.assertEqual(selected['total'],item['count'],item)

    def test_collection_map_keeps_isolates_and_links_journals_with_evidence(self):
        topic = 'operando diffraction layered cathode oxygen migration stacking faults'
        for index in range(23):
            self.add(f'map-{index}', {'doi': f'10.1234/map-{index}', 'year': 2019 + index % 5,
                'journal': 'Materials A' if index % 2 == 0 else 'Materials B',
                **({'abstract': topic} if index < 2 else {})})
        self.store.journalImpactFactor({'projectId': self.pid, 'documentId': 'map-0',
            'edition': 2024, 'value': 9.3, 'source': 'Synthetic measurement fixture'})
        self.store.journalImpactFactor({'projectId': self.pid, 'documentId': 'map-0',
            'edition': 2023, 'value': 8.7, 'source': 'Older synthetic measurement fixture'})
        graph = self.store.collectionMap({'projectId': self.pid})
        ids = {row['id']: row for row in graph['nodes']}
        self.assertEqual(graph['totalPapers'], 123)
        self.assertEqual(len(ids), 123)
        self.assertEqual(ids['map-0']['impactFactor']['edition'], 2024)
        self.assertEqual(ids['map-0']['impactFactor']['value'], 9.3)
        self.assertNotIn('impactFactor', ids['map-1'])
        self.assertTrue(all(0 < item['x'] < 1 and 0 < item['y'] < 1 for item in ids.values()))
        edge = next(row for row in graph['content'] if {row['from'], row['to']} == {'map-0', 'map-1'})
        self.assertGreaterEqual(len(set(edge['terms']).intersection(topic.split())), 3)
        self.assertEqual(edge['basis'], ['abstract', 'abstract'])
        journal = next(row for row in graph['journalLinks'] if {row['from'], row['to']} == {'materials a', 'materials b'})
        self.assertTrue(any(row['kind'] == 'content' for row in journal['evidence']))

    def test_doi_edges_require_bibliography_evidence_and_keep_source_pages(self):
        from literature_pdf import PARSER
        with self.store.db:
            for doc, page, refs in [('0',8,'10.1234/paper-1. 10.1234/shared; 10.1234/shared'),
                                    ('1',6,'10.1234/shared 10.1234/paper-1')]:
                rev = doc + ':graph'
                body = 'Body DOI 10.1234/paper-2\nReferences\n'
                text = body + refs
                metadata = {'blocks':[{'startOffset':len(body),'endOffset':len(text),'sectionRole':'references'}]}
                self.store.db.execute('INSERT INTO index_revisions VALUES(?,?,?,?,?)',(rev,doc,PARSER,'{}','2026-01-01'))
                self.store.db.execute('UPDATE documents SET active_revision=?,parser=? WHERE id=?',(rev,PARSER,doc))
                self.store.db.execute('INSERT INTO revision_pages VALUES(?,?,?,?,?,?,?,?)',(rev,page,str(page),text,text,'ok',None,json.dumps(metadata)))
        graph = self.store.paperRelations({'projectId':self.pid,'folder':'Corrosion'})
        self.assertEqual(graph['totalPapers'],40)
        self.assertEqual(graph['referenceCoverage'],2)
        self.assertEqual(graph['direct'],[{'from':'0','to':'1','references':[{'doi':'10.1234/paper-1','fromPage':8,'fromRevision':'0:graph'}]}])
        self.assertEqual(graph['shared'],[{'from':'0','to':'1','count':1,'references':[{
            'doi':'10.1234/shared','fromPage':8,'toPage':6,'fromRevision':'0:graph','toRevision':'1:graph'}]}])
        pins = {'0':'0:graph', '1':'1:graph'}
        pair = self.store.paperRelations({'projectId':self.pid,'pinnedPair':pins,'forCloud':True})
        self.assertEqual(pair['direct'], graph['direct'])
        self.assertEqual(pair['shared'], graph['shared'])
        self.assertEqual({node['id']:node['indexRevision'] for node in pair['nodes']}, pins)
        with self.assertRaisesRegex(ValueError, '索引版本已变化'):
            self.store.paperRelations({'projectId':self.pid,'pinnedPair':{**pins,'0':'retired'},'forCloud':True})
        with self.assertRaisesRegex(ValueError, '不同的题录'):
            self.store.paperRelations({'projectId':self.pid,'pinnedPair':{'1':'1:graph','duplicate':''},'forCloud':True})
        self.assertEqual(set(self.store.missingFullText({'projectId':self.pid})['documentIds']),{str(i) for i in range(70,100)})
        trail = self.store.paperReferences({'projectId':self.pid,'documentId':'0'})
        self.assertEqual(trail['indexRevision'],'0:graph')
        self.assertEqual(trail['references'],[{'doi':'10.1234/paper-1','page':8},{'doi':'10.1234/shared','page':8}])
        matches = self.store.referenceMatches({'projectId':self.pid,'dois':['10.1234/shared','10.1234/paper-1','10.1234/history']})
        self.assertEqual(matches['items'][0]['documentId'],'1')
        self.assertEqual(len(matches['items']),1)
        other = self.store.projectCreate({'name':'Independent collection'})['project']['id']
        self.assertEqual(self.store.referenceMatches({'projectId':other,'dois':['10.1234/paper-1']})['items'],[])
        with self.assertRaises(ValueError):
            self.store.paperReferences({'projectId':other,'documentId':'0'})
        with self.assertRaisesRegex(ValueError, '当前文献集合'):
            self.store.paperRelations({'projectId':other,'pinnedPair':pins,'forCloud':True})
        with self.store.db:
            self.store.db.execute("""UPDATE documents SET metadata_json=json_set(metadata_json,
                '$.pdfAttachment.acquisition.cloudAllowed',json('false')) WHERE id='1'""")
        self.assertEqual(self.store.paperRelations({'projectId':self.pid,'pinnedPair':pins,'forCloud':True}),pair)

    def test_printed_references_without_dois_retain_pages_numbers_and_direction(self):
        from literature_pdf import PARSER
        title='Measuring regulated charge at oxide boundaries during battery cycling'
        authors={'authors':['Ellen Row'],'year':2020,'journal':'Nature Communications'}
        self.add('stamp',authors)
        for key in ('citing','peer','control'):
            self.add(key,{})
        def index(key, page, text):
            rev=key+':printed'
            with self.store.db:
                self.store.db.execute('INSERT INTO index_revisions VALUES(?,?,?,?,?)',(rev,key,PARSER,'{}','2026-01-01'))
                self.store.db.execute('UPDATE documents SET active_revision=?,parser=? WHERE id=?',(rev,PARSER,key))
                blocks=[] if page==1 else [{'startOffset':0,'endOffset':len(text),'sectionRole':'references'}]
                self.store.db.execute('INSERT INTO revision_pages VALUES(?,?,?,?,?,?,?,?)',(rev,page,str(page),text,text,'ok',None,json.dumps({'blocks':blocks})))
        with self.store.db:
            self.store.db.execute('UPDATE documents SET title=? WHERE id=?',(title,'stamp'))
        index('stamp',1,'Nature Communications | (2020) 8:1234 | DOI: 10.1234/stamp')
        index('citing',7,'[8] a) H. Orr, Electrochem. Commun. 2020, 8, 1234; b) E. Row, Nat. Commun. 2020, 8, 1234.\n'
              '[9] V. Bell, A. Fry, Nano Lett. 2013, 9, 337.')
        index('peer',5,'(13) Bell, V.; Fry, A. A traceable result for testing. Nano Letters 9, 337–349 (2013).\n'
              '(14) Row, E. '+title+'. Nature Communications 8, 1234 (2020).')
        index('control',4,'1. Row, E. Supplemental data for '+title+'. Electrochemistry Communications 8, 1234 (2020).\n'
              '2. Bell, V. A similar journal with the same author and locator. Chemistry Letters 9, 337–349 (2013).\n'
              'ACKNOWLEDGEMENTS\nThe authors thank the author of 10.1234/paper-4.')
        graph=self.store.collectionMap({'projectId':self.pid})
        direct={(e['from'],e['to']): e['references'][0] for e in graph['direct']}
        self.assertEqual(set(direct),{('citing','stamp'),('peer','stamp')})
        self.assertEqual((direct['citing','stamp']['fromPage'],direct['citing','stamp']['fromNumber']),(7,'8b'))
        self.assertEqual(direct['peer','stamp']['fromNumber'],'14')
        self.assertEqual(len(graph['shared']),1)
        edge=graph['shared'][0]
        self.assertEqual((edge['from'],edge['to'],edge['count']),('citing','peer',2))
        self.assertEqual({(r['fromNumber'],r['toNumber']) for r in edge['references']},{('8b','14'),('9','13')})
        self.assertTrue(all(r['fromPage']==7 and r['toPage']==5 for r in edge['references']))

if __name__=='__main__':unittest.main()
