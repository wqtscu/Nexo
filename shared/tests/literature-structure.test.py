"""Finite layout/migration regression with synthetic fixtures, no cloud requests."""
import importlib.util,json,subprocess,sys,time,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT/'backend'))
import literature_pdf as pdf
import literature_store
from literature_store import Store
from literature_retrieval import fuse_rankings
spec=importlib.util.spec_from_file_location('fixtures',Path(__file__).with_name('literature-fixtures.py'));fixtures=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixtures)
BASE=ROOT/'build'/'literature-tests'/('literature-structure-'+str(time.time_ns()));BASE.mkdir(parents=True)

class StructureTests(unittest.TestCase):
 def test_cross_paper_search_retains_candidates_from_shorter_documents(self):
  long_document=[f'long-{page}' for page in range(1, 8)]
  candidates=[*long_document,'short-1']
  pages={chunk:('long',i) for i,chunk in enumerate(long_document,1)}
  pages['short-1']=('short',3)
  diverse=[chunk for chunk,_ in fuse_rankings(candidates,candidates,pages,True,6)]
  self.assertEqual(diverse,[*long_document[:3],'short-1',*long_document[3:5]])
  self.assertEqual([chunk for chunk,_ in fuse_rankings(long_document,[],pages,True,6)],long_document[:6])

 def test_original_heading_roles_and_no_reference_labels(self):
  for t in ['Introduction','INTRODUCTION','1. Introduction','IV. Introduction']:self.assertEqual(pdf.heading_role(t),'introduction')
  self.assertEqual(pdf.heading_role('Main'),'main');self.assertEqual(pdf.heading_role('Summary'),'other')
  self.assertEqual(pdf.heading_title({'text':'Summary'}),'Summary')
  self.assertIsNone(pdf.heading_title({'text':'1. Liu, S. A complicated scientific article','currentRole':'references'}))
  for t in ['Sample Dose','CdTe','4.3V (Ch.)','1 C','0.2 C']:self.assertIsNone(pdf.heading_title({'text':t,'bold':True,'gapBefore':40,'size':10}))

 def test_confident_alternating_columns_only(self):
  lines=[]
  for i in range(10):
   for x,lane in [(50,'LEFT'),(320,'RIGHT')]:lines.append({'text':lane+' '+str(i)+' '+'body text '*6,'x':x,'y':700-i*22,'size':10,'mixed':False})
  ordered,mode,warnings=pdf._ordered_lines(lines,600,800);self.assertEqual(mode,'two_column_geometry');self.assertEqual([x['text'].split()[0] for x in ordered],['LEFT']*10+['RIGHT']*10);self.assertFalse(warnings)
  stable=[*lines[::2],*lines[1::2]];same,mode,_=pdf._ordered_lines(stable,600,800);self.assertEqual(same,stable);self.assertEqual(mode,'content_stream')

 def test_reader_preserves_short_printed_headings_and_rejects_axis_labels(self):
  def line(text,x,y,bold=False):
   return dict(text=text,x=x,y=y,bold=bold,rotated=False,size=9)
  lines=[line('Zero-gap experiments',40,350,True),line('Gas entered the first chamber.',40,339),
         line('ACN',250,310,True),line('The sample was then measured.',40,300),
         line('TEA',306,250,True),line('The TEA model was calibrated.',306,239),
         line('Fig. 3 | Model',40,210,True),line('Samples were measured during cycling.',40,198)]
  self.assertEqual(pdf.reading_headings(lines),['Zero-gap experiments','TEA'])

 def test_mismatched_visitor_disables_geometric_cleanup(self):
  class Page:
   mediabox=SimpleNamespace(width=600,height=800)
   def extract_text(self,visitor_text):visitor_text('not matching content',[1,0,0,1,0,0],[1,0,0,1,40,799],{},10);return 'Actual body must remain\n'
  raw,lines,_,mapped=pdf._page_geometry(Page());self.assertFalse(mapped);self.assertEqual(raw,'Actual body must remain\n');self.assertIsNone(lines[0]['y']);self.assertIsNone(lines[0]['x'])

 def test_fragmented_table_uses_layout_without_guessing_numbers(self):
  file=BASE/'table-placeholder.pdf';file.write_bytes(b'local fixture')
  raw='Table S1. Synthetic performance\nCapacity\n1\n35\nEnergy\n89\n.4\n'
  layout='Table S1. Synthetic performance\nMaterial           A        B        C\nCapacity          140      135      167\nEnergy          104.5     89.4    114.9'
  class Page:
   mediabox=SimpleNamespace(width=600,height=800)
   def get_contents(self):return None
   def extract_text(self,**kwargs):return layout
  reader=SimpleNamespace(pages=[Page()],page_labels=['S25'],metadata={},is_encrypted=False)
  geometry=(raw,[{'text':raw.strip(),'rawStart':0,'rawEnd':len(raw),'x':40,'y':700,'size':10,'bold':False,'rotated':False,'mixed':False}],[],True)
  with patch('pypdf.PdfReader',return_value=reader),patch.object(pdf,'_page_geometry',return_value=geometry):page=list(pdf.extract_pages(file))[1]
  self.assertEqual(page['text'],layout);self.assertEqual(page['rawText'],raw);self.assertEqual(page['readingOrder'],'table_layout');self.assertEqual(page['blocks'][0]['blockType'],'table');self.assertIn('135',page['text']);self.assertIn('89.4',page['text']);self.assertEqual(page['pageLabel'],'S25')

 def test_missing_indirect_title_uses_first_printed_title_baseline(self):
  class MissingObject:
   def get_object(self):
    raise ValueError('unresolved metadata reference')

  file = BASE / 'fragmented-title.pdf'
  file.write_bytes(b'local fixture')
  reader = SimpleNamespace(
   pages=[SimpleNamespace(mediabox=SimpleNamespace(width=600, height=800),get_contents=lambda:None)],
   page_labels=['1'], metadata={'/Title': MissingObject(), '/Author': MissingObject()},
   is_encrypted=False,
  )
  words = ['A', 'Long', 'Title', 'Printed', 'as', 'Separate', 'Fragments']
  lines = [dict(text=word, x=75 + i * 45, y=715, size=11, rotated=False)
           for i, word in enumerate(words)]
  lines.append(dict(text='First Author', x=245, y=675, size=11, rotated=False))
  with patch('pypdf.PdfReader', return_value=reader), patch.object(pdf, '_page_geometry', return_value=('', lines, [], True)):
   metadata = next(pdf.extract_pages(file))
  self.assertEqual(metadata['title'], ' '.join(words))
  self.assertEqual(metadata['author'], '')
  self.assertEqual(pdf._fragmented_front_title(lines[:-3], 600, 800), '')

 def test_real_synthetic_sections_keep_chunk_offsets_and_blank_pages(self):
  file=BASE/'sections.pdf';fixtures.make_pdf(file,['Abstract\nA short synthetic abstract.\nIntroduction\nBackground paragraph.','Main\nA standalone main section.\nReferences\n1. Example, A. A reference title.'])
  pages=list(pdf.extract_pages(file))[1:];self.assertEqual(pages[0]['status'],'indexed');self.assertIn('INTRODUCTION',' '.join((b['sectionTitle'] or '').upper() for b in pages[0]['blocks']))
  self.assertTrue(pages[0]['removedMargins']);self.assertFalse(any('页眉' in x for x in pages[0]['qualityWarnings']))
  self.assertNotIn('1. Example, A. A reference title.',[b['sectionTitle'] for b in pages[1]['blocks']])
  for page in pages:
   for c in pdf.structured_chunks(page):
    self.assertEqual(c['text'],page['text'][c['startOffset']:c['endOffset']])
    self.assertTrue(all(0<=a<b<=len(page['rawText']) for a,b in c['rawRanges']))
  from pypdf import PdfWriter
  blank=BASE/'blank.pdf';w=PdfWriter();w.add_blank_page(width=600,height=800)
  with blank.open('wb') as f:w.write(f)
  self.assertEqual(list(pdf.extract_pages(blank))[1]['status'],'blank')

 def test_paragraph_grouping_keeps_real_heading_and_caption_boundaries(self):
  texts=['Introduction\n','First paragraph.\n','Second paragraph.\n','Figure 1. First caption.\n','Further caption text.\n','Figure 2. Separate caption.\n','Introduction\n','Repeated heading body.']
  blocks=[];offset=0
  for i,text in enumerate(texts):
   blocks.append({'startOffset':offset,'endOffset':offset+len(text),'sectionTitle':None if 3<=i<=5 else 'Introduction','sectionRole':'other' if 3<=i<=5 else 'introduction','blockType':'caption' if 3<=i<=5 else 'text','startsSection':i in (0,6),'startsCaption':i in (3,5)})
   offset+=len(text)
  page={'text':''.join(texts),'blocks':blocks};result=list(pdf.structured_chunks(page))
  self.assertEqual(len(result),4);self.assertEqual(result[0]['text'],''.join(texts[:3]));self.assertEqual(result[1]['text'],''.join(texts[3:5]));self.assertEqual(result[2]['text'],texts[5]);self.assertEqual(result[3]['text'],''.join(texts[6:]))
  for c in result:self.assertEqual(c['text'],page['text'][c['startOffset']:c['endOffset']])

 def test_unnamed_bibliography_excluded_in_new_and_legacy_evidence(self):
  file=BASE/'unnamed-bibliography.pdf'
  fixtures.make_pdf(file,[
   'V . CONCLUSIONS\nVERIFIEDRESULT remained in the study body.\nAcknowledgments\nThank you.\n'
   '[1] A. Example. REFERENCEONLY. Journal, 1(2):10–20, 2001.\n'
   '[2] B. Example. REFERENCEONLY. Journal, 3(4):30–40, 2002.\n'
   '[3] C. Example. REFERENCEONLY. Journal, 4(5):10–20, 2003.',
   'A continued reference line.\n[4] D. Example. REFERENCEONLY. Journal, 5(6):10–20, 2004.',
   'Appendix A\nAPPENDIXBODY is available.'
  ])
  pages=list(pdf.extract_pages(file))[1:]
  self.assertEqual(pdf.heading_role('V . CONCLUSIONS'),'conclusion')
  chunks=list(pdf.structured_chunks(pages[0]))
  self.assertTrue(any(c['sectionRole']=='conclusion' and 'VERIFIEDRESULT' in c['text'] for c in chunks))
  self.assertTrue(all(c['sectionRole']=='references' and c['sectionTitle'] is None for c in chunks if 'REFERENCEONLY' in c['text']))
  self.assertEqual(pages[1]['sectionRole'],'references')
  self.assertTrue(all(c['sectionRole']!='references' for c in pdf.structured_chunks(pages[2])))
  self.assertIsNone(pdf.bibliography_start('1. Temperature at 2000\n2. Pressure at 2001\n3. Time in 2002'))

  store=Store(BASE/'bibliography-library');self.addCleanup(store.db.close)
  pid=store.projectCreate({'name':'Reference boundaries'})['project']['id']
  def add():
   job=store.jobCreate({'projectId':pid,'paths':[str(file)]});result=store.jobRun({'jobId':job['jobId']})
   self.assertEqual(result['failed'],0,result)
   return result['items'][0]['documentId']
  old='pypdf/6.21.4+sections-2'
  with patch.object(pdf,'bibliography_start',return_value=None),patch.object(pdf,'PARSER',old),patch.object(literature_store,'PARSER',old):
   doc=add()
  args={'projectId':pid,'documentId':doc}
  historical=store.source({**args,'page':2})
  self.assertIn('REFERENCEONLY',historical['pageText'])
  for _ in range(2):
   self.assertEqual(store.search({'projectId':pid,'query':'REFERENCEONLY'})['items'],[])
   self.assertTrue(store.search({'projectId':pid,'query':'VERIFIEDRESULT'})['items'])
   self.assertTrue(store.search({'projectId':pid,'query':'APPENDIXBODY'})['items'])
   body=store.source({**args,'page':1,'evidenceOnly':True})['pageText']
   self.assertIn('VERIFIEDRESULT',body);self.assertNotIn('REFERENCEONLY',body)
   refs=store.source({**args,'page':2,'evidenceOnly':True})
   self.assertEqual(refs['pageStatus'],'references');self.assertFalse(refs['pageText'])
   self.assertEqual(add(),doc)
  pinned=store.source({**args,'page':2,'indexRevision':historical['indexRevision']})
  self.assertEqual(pinned['pageText'],historical['pageText'])

 def test_clipping_path_is_not_painted_content(self):
  from pypdf import PdfWriter
  from pypdf.generic import NameObject,DecodedStreamObject
  file=BASE/'clipped-blank.pdf';w=PdfWriter();page=w.add_blank_page(width=600,height=800)
  content=DecodedStreamObject();content.set_data(b'q 0 0 600 800 re W* n Q')
  page[NameObject('/Contents')]=w._add_object(content)
  with file.open('wb') as f:w.write(f)
  self.assertEqual(list(pdf.extract_pages(file))[1]['status'],'blank')

 def test_supplement_contents_does_not_hide_body_and_keeps_next_bibliography(self):
  file=BASE/'supplement-contents.pdf'
  cover='Supplementary Materials for\nExample paper\nThis PDF file includes:\nSupplementary Text\nFigs. S1 to S3\nTables S1 to S4\nReferences\nOther supplementary files follow.'
  sections=['Main\nObservation.\nReferences\n1. First, A. MAINCITEDONLY. Journal 12, 100-123 (2001).',cover,
            'Supplementary Text\nSUPPRESULT is measured on the physical third page.',
            'Continued observations.\nReferences\n1. Last, B. SUPPCITEDONLY. Journal 15, 200-225 (2015).']
  fixtures.make_pdf(file,sections)
  self.assertIsNone(pdf.bibliography_start(cover))
  self.assertTrue(pdf.supplement_heading('Supplementary Materials for Learning Motifs'))
  self.assertFalse(pdf.supplement_heading('Supplementary materials for this study were deposited online.'))
  handoff='This PDF file includes:\nFigures S1 to S3\nReferences\n1. Author, A. Journal 12, 100-123 (2001).'
  self.assertEqual(pdf.bibliography_start(handoff),handoff.index('References'))
  store=Store(BASE/'supplement-contents-library');self.addCleanup(store.db.close)
  pid=store.projectCreate({'name':'Supplement boundaries'})['project']['id']
  job=store.jobCreate({'projectId':pid,'paths':[str(file)]})
  doc=store.jobRun({'jobId':job['jobId']})['items'][0]['documentId']
  args={'projectId':pid,'documentId':doc}
  rev=store.source({**args,'page':1})['indexRevision']
  def verify():
   for p,word in [(2,'Other supplementary files'),(3,'SUPPRESULT'),(4,'Continued observations')]:
    value=store.source({**args,'page':p,'readingBody':True})
    self.assertEqual(value['page'],p)
    pos=value['pageText'].index(word)
    self.assertFalse(any(a<=pos<b for a,b in value['referenceRanges']))
    self.assertTrue(all(b['sectionRole']!='references' for b in value['blocks'] if b['startOffset']<=pos<b['endOffset']))
   hit=store.search({**args,'query':'SUPPRESULT','retrieval':'lexical','distinctPages':True})['items'][0]
   self.assertEqual(hit['page'],3);self.assertNotEqual(hit['sectionRole'],'references')
   self.assertIn('SUPPRESULT',store.source({**args,'chunkId':hit.get('anchorChunkId',hit['chunkId']),'indexRevision':rev,'evidenceOnly':True})['chunk']['text'])
   for word,p in [('MAINCITEDONLY',1),('SUPPCITEDONLY',4)]:
    self.assertFalse(store.search({**args,'query':word})['items'])
    self.assertNotIn(word,store.source({**args,'page':p,'evidenceOnly':True})['pageText'])
    cite=store.search({**args,'query':word,'readerEvidence':True,'indexRevision':rev})['items'][0]
    self.assertEqual((cite['page'],cite['sectionRole']),(p,'references'))
   outline=store.source({**args,'page':3})['document']['outline']
   self.assertEqual([r['page'] for r in outline if r['role']=='references'],[1,4])
  verify()
  # Reproduce the old parser carrying References across a cover and body.
  with store.db:
   old='pypdf/6.21.4+sections-5'
   store.db.execute('UPDATE documents SET parser=? WHERE id=?',(old,doc))
   store.db.execute('UPDATE index_revisions SET parser=? WHERE id=?',(old,rev))
   for p in (2,3,4):
    m=json.loads(store.db.execute('SELECT metadata_json FROM revision_pages WHERE revision_id=? AND page=?',(rev,p)).fetchone()[0])
    for blk in m['blocks']:
     blk.update(sectionRole='references',sectionTitle='References')
    m.update(sectionRole='references',sectionTitle='References')
    store.db.execute('UPDATE revision_pages SET metadata_json=? WHERE revision_id=? AND page=?',(json.dumps(m),rev,p))
    store.db.execute("UPDATE chunks SET section_role='references',section_title='References' WHERE revision_id=? AND page=?",(rev,p))
  frozen=[tuple(r) for r in store.db.execute('SELECT page,text,metadata_json FROM revision_pages WHERE revision_id=? ORDER BY page',(rev,))]
  verify()
  self.assertEqual(frozen,[tuple(r) for r in store.db.execute('SELECT page,text,metadata_json FROM revision_pages WHERE revision_id=? ORDER BY page',(rev,))])

 def test_inline_image_requires_visual_or_ocr_review(self):
  from pypdf import PdfWriter
  from pypdf.generic import NameObject,DecodedStreamObject
  file=BASE/'inline-image.pdf';w=PdfWriter();page=w.add_blank_page(width=100,height=100)
  content=DecodedStreamObject();content.set_data(b'q 50 0 0 50 10 10 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q')
  page[NameObject('/Contents')]=w._add_object(content)
  with file.open('wb') as f:w.write(f)
  self.assertEqual(list(pdf.extract_pages(file))[1]['status'],'needs_ocr')

 def test_schema1_upgrade_reindex_keeps_all_historical_citations(self):
  # Materialize the exact v1 columns/text identity without depending on build
  # snapshots. The independent real-corpus QA also migrates the frozen v1 store.
  import hashlib,shutil
  from pypdf import PdfReader
  library=BASE/'migration-library';file=BASE/'migration.pdf';fixtures.make_pdf(file,['Introduction\nCurrent body phrase.','Results\nVerified synthetic result.'])
  with patch.object(Store,'_migrate_v2',return_value=None):legacy_store=Store(library)
  pid=legacy_store.projectCreate({'name':'Synthetic migration'})['project']['id'];did='ld_synthetic_legacy';sha=hashlib.sha256(file.read_bytes()).hexdigest()
  relative='projects/'+pid+'/files/'+sha+'.pdf';managed=library/relative;managed.parent.mkdir(parents=True);shutil.copyfile(file,managed)
  reader=PdfReader(file);texts=[pdf.normalized_text(page.extract_text()) for page in reader.pages]
  with legacy_store.db:
   legacy_store.db.execute('INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',(did,pid,sha,relative,'Synthetic migration','{}','indexed',2,'pypdf/6.21.4',None,'2026-01-01','2026-01-01'))
   legacy_store.db.execute('INSERT INTO sources VALUES(?,?,?,?,?,?,?)',(pid,str(file),str(file),'pdf','migration.pdf',did,'2026-01-01'))
   for number,text in enumerate(texts,1):
    cid=f'{did}:p{number}:c0'
    legacy_store.db.execute('INSERT INTO pages VALUES(?,?,?,?,?,?)',(did,number,str(number),text,'indexed',None))
    legacy_store.db.execute('INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?)',(cid,pid,did,number,0,0,len(text),text))
    legacy_store.db.execute('INSERT INTO chunk_fts VALUES(?,?,?,?)',(cid,pid,did,pdf.search_tokens(text)))
  legacy_store.db.close()
  hit={'documentId':did,'chunkId':did+':p1:c0','sha256':sha};old_page={'page':1,'pageText':texts[0],'chunk':{'text':texts[0]}}
  store=Store(library);self.addCleanup(store.db.close);self.assertEqual(store.db.execute('PRAGMA user_version').fetchone()[0],5)
  probe={'projectId':pid,'query':'verifide','retrieval':'hybrid'}
  before=store.search(probe)['items'];self.assertTrue(before)
  self.assertEqual(store.backfillSearch({}),{'complete':True})
  self.assertEqual([r['chunkId'] for r in before],[r['chunkId'] for r in store.search(probe)['items']])
  self.assertEqual(store.source({'projectId':pid,'documentId':hit['documentId'],'chunkId':hit['chunkId']})['chunk']['text'],old_page['chunk']['text'])
  j=store.jobCreate({'projectId':pid,'paths':[str(file)]});run=store.jobRun({'jobId':j['id']});self.assertEqual(run['failed'],0);self.assertNotEqual(run['items'][0]['status'],'reused')
  current=store.source({'projectId':pid,'documentId':hit['documentId'],'page':1});rev=current['indexRevision'];self.assertNotIn('RESEARCH',current['pageText']);self.assertIn('RESEARCH',current['rawPageText']);self.assertTrue(current['document']['outline'])
  self.assertEqual(store.search({'projectId':pid,'query':'RESEARCH'})['items'],[])
  archived=store.source({'projectId':pid,'documentId':hit['documentId'],'page':old_page['page'],'includeArchived':True,'expectedSha256':hit['sha256']});self.assertEqual(archived['pageText'],old_page['pageText']);self.assertTrue(archived['indexRevision'].endswith(':legacy'))
  old_chunk=store.source({'projectId':pid,'documentId':hit['documentId'],'chunkId':hit['chunkId'],'includeArchived':True,'expectedSha256':hit['sha256']});self.assertEqual(old_chunk['chunk']['text'],old_page['chunk']['text'])
  fixed=store.source({'projectId':pid,'documentId':hit['documentId'],'page':1,'indexRevision':rev,'includeArchived':True,'expectedSha256':hit['sha256']});self.assertEqual(fixed['pageText'],current['pageText'])
  with self.assertRaisesRegex(ValueError,'索引版本'):store.source({'projectId':pid,'documentId':hit['documentId'],'indexRevision':'unknown'})
  with self.assertRaisesRegex(ValueError,'指定索引版本'):store.source({'projectId':pid,'documentId':hit['documentId'],'chunkId':hit['chunkId'],'indexRevision':rev})
  self.assertEqual(store.documents({'projectId':pid})['total'],1)
  j=store.jobCreate({'projectId':pid,'paths':[str(file)]});self.assertEqual(store.jobRun({'jobId':j['id']})['items'][0]['status'],'reused')
  newhit=store.search({'projectId':pid,'query':'Current body'})['items'][0];self.assertEqual(newhit['indexRevision'],rev);self.assertEqual(newhit['sectionRole'],'introduction')

if __name__=='__main__':unittest.main(verbosity=2)
