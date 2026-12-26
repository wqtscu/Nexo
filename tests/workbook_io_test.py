import hashlib,json,sys,tempfile,unittest,zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
import openpyxl,workbook_io,table_io,lab_parsers

class WorkbookTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version']))
        self.root=Path(self.temp.name)
        w=openpyxl.Workbook();w.active.title='Readme';w.active.append(['Not a data table'])
        s=w.create_sheet('Matrix');s.append(['Class A']);s.append([None,'z','a','b']);s.append(['z',0,1.5,2]);s.append(['a',None,0,1]);s.append(['b',None,None,0])
        s=w.create_sheet('Values');s.append(['Instrument header']);s.append(['time_s','signal']);s.append([0,10]);s.append([1,12])
        self.file=self.root/'publisher.xlsx';w.save(self.file);w.close()
    def tearDown(self):self.temp.cleanup()
    def test_letter_column_context_is_verified_and_retains_original_headers(self):
        request={'path':self.file,'sha256':hashlib.sha256(self.file.read_bytes()).hexdigest(),'sheet':'Values','data_start_row':3,'columns':['A','B']}
        result=workbook_io.column_context(request)
        self.assertEqual(result['columns'][0]['headers'],['Instrument header','time_s'])
        self.assertEqual(result['columns'][1]['headers'],[None,'signal'])
        with self.assertRaisesRegex(ValueError,'校验'):workbook_io.column_context({**request,'sha256':'0'*64})

    def test_requires_explicit_sheet_and_preserves_original(self):
        before=hashlib.sha256(self.file.read_bytes()).hexdigest()
        with self.assertRaisesRegex(ValueError,'Multiple worksheets'):workbook_io.extract(self.file,{})
        r=table_io.import_table({'path':str(self.file),'target':str(self.root/'import'),'sheet':'Values','header_row':2})
        self.assertEqual(r['rows'],2);self.assertEqual(r['fields'],['time_s','signal'])
        self.assertEqual(r['meta']['original_sha256'],before)
        self.assertEqual(hashlib.sha256(self.file.read_bytes()).hexdigest(),before)
        self.assertEqual((self.root/'import/original.xlsx').read_bytes(),self.file.read_bytes())
    def test_matrix_order_and_missing_are_not_recomputed(self):
        rows,fields,meta=workbook_io.extract(self.file,{'sheet':'Matrix','cell_range':'A2:D5','layout':'matrix'})
        self.assertEqual(fields,['column','row','value']);self.assertEqual(meta['row_order'],['z','a','b']);self.assertEqual(meta['column_order'],['z','a','b'])
        self.assertEqual(len(rows),9);self.assertEqual(sum(r['value']=='' for r in rows),3)
        self.assertEqual(rows[1],{'column':'a','row':'z','value':'1.5'})
        with self.assertRaisesRegex(ValueError,'row label'):workbook_io.extract(self.file,{'sheet':'Matrix','cell_range':'B2:D5','layout':'matrix'})
    def test_bounds_and_bad_headers_fail_closed(self):
        for region in ['A:B','A0:D5','A2:D500','D5:A2']:
            with self.assertRaises(ValueError):workbook_io.extract(self.file,{'sheet':'Matrix','cell_range':region})
        with self.assertRaisesRegex(ValueError,'headers'):workbook_io.extract(self.file,{'sheet':'Matrix','cell_range':'A2:D5'})
        p=workbook_io.preview({'path':str(self.file),'sheet':'Matrix','cell_range':'A2:D5'})
        self.assertEqual(p['column_letters'],['A','B','C','D']);self.assertIsNone(p['cells'][0][0])
    def test_incorrect_publisher_dimensions_are_recounted(self):
        replacement=self.root/'broken-dimensions.xlsx'
        with zipfile.ZipFile(self.file) as source,zipfile.ZipFile(replacement,'w') as target:
            for info in source.infolist():
                b=source.read(info.filename)
                if info.filename=='xl/worksheets/sheet3.xml':b=b.replace(b'ref="A1:B4"',b'ref="A1:A1"')
                target.writestr(info,b)
        rows,fields,_=workbook_io.extract(replacement,{'sheet':'Values','header_row':2})
        self.assertEqual(len(rows),2);self.assertEqual(fields,['time_s','signal'])
        rows,fields=lab_parsers.read(replacement,sheet='Values',header_row=2)
        self.assertEqual(len(rows),2)

if __name__=='__main__':unittest.main()
