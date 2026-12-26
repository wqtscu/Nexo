import sys, unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'backend'))
from literature_evidence import select_evidence,SEPARATOR
from literature_pdf import table_passages

class EvidenceTests(unittest.TestCase):
    def test_conclusion_after_keyword_is_retained_and_offsets_are_exact(self):
        opening='Study control procedure. '+('Irrelevant background sentence. '*45)
        conclusion='Measurement comparison. The uncertainty estimate was 0.037 with an interval of 0.02 to 0.06.'
        text=opening+'\n'+conclusion
        blocks=[dict(startOffset=0,endOffset=len(opening),sectionRole='methods'),
                dict(startOffset=len(opening)+1,endOffset=len(text),sectionRole='results')]
        result=select_evidence(text,blocks,['measurement comparison uncertainty'])
        self.assertIn('0.037',result['excerpt'])
        self.assertEqual(result['excerpt'],SEPARATOR.join(text[a:b] for a,b in result['evidenceRanges']))
        self.assertLessEqual(len(result['excerpt']),1800)

    def test_references_never_used_as_an_answer(self):
        text='References\nMeasurement uncertainty estimate 0.037.'
        self.assertIsNone(select_evidence(text,[dict(startOffset=0,endOffset=len(text),sectionRole='references')],['uncertainty']))

    def test_table_empty_column_and_sign_preserved(self):
        raw='Table 2. Synthetic measurements (mg)\nSample       First       Second       Third\nAlpha        -0.1                     4.2\nBeta          1.2         2.4         5.6\n'
        table=list(table_passages(raw))[0][1]
        self.assertIn('Alpha        -0.1                     4.2',table)
        self.assertNotIn('|',table)
        result=select_evidence(table,[dict(startOffset=0,endOffset=len(table),blockType='table')],['Alpha measurements'])
        self.assertEqual(result['excerpt'],table)
        self.assertIn('(mg)',result['excerpt'])
        self.assertIsNone(select_evidence(table,[dict(startOffset=0,endOffset=len(table),blockType='table')],['Alpha'],budget=70))

    def test_long_table_keeps_header_and_specific_row(self):
        text='Table 4. Registered samples\nRank      Material                   Mass (mg)\n'
        for i in range(1,65):
            text+=f'{i}       Alloy Batch Item_{i:02d}       {i+100}.25\n'
        row=text.index('59       Alloy')
        blocks=[dict(startOffset=0,endOffset=len(text),blockType='table')]
        result=select_evidence(text,blocks,['alloy batch item 59 mass'],budget=300,anchor=(row,row+24))
        self.assertIn('Mass (mg)',result['excerpt'])
        self.assertIn('159.25',result['excerpt'])
        self.assertNotIn('158.25',result['excerpt'])
        self.assertEqual(result['excerpt'],SEPARATOR.join(text[a:b] for a,b in result['evidenceRanges']))

if __name__=='__main__':unittest.main()
