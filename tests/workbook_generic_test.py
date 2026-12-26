"""Format-level regressions use unrelated synthetic sensor data, never private values."""
import hashlib,io,json,sys,tempfile,unittest,zipfile
from pathlib import Path
import xml.etree.ElementTree as ET
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import openpyxl,workbook_images as images,workbook_io,table_io
from PIL import Image
from openpyxl.drawing.image import Image as XLImage
S=images.S;P=images.P;R=images.R

def fixture(root,rich=True):
    p=root/'sensors.xlsx';png=root/'reference.png'
    Image.new('RGB',(18,12),(55,100,200)).save(png)
    w=openpyxl.Workbook();s=w.active;s.title='Sensors';s.append(['X','Y','X','Y']);s.append([0,12,0,30]);s.append([1,None,2,31]);s.append([2,14,4,32]);s['F2']='#VALUE!'
    if not rich:s.add_image(XLImage(str(png)),'H3')
    w.save(p)
    if not rich:return p
    with zipfile.ZipFile(p) as z:parts={n:z.read(n) for n in z.namelist()}
    sheet=ET.fromstring(parts['xl/worksheets/sheet1.xml']);sheet.find(f'.//{{{S}}}c[@r="F2"]').set('vm','1');parts['xl/worksheets/sheet1.xml']=ET.tostring(sheet)
    relations=ET.fromstring(parts['xl/_rels/workbook.xml.rels'])
    for id,kind,target in [('meta','sheetMetadata','metadata.xml'),('rv','rdRichValue','richData/rdrichvalue.xml'),('rvs','rdRichValueStructure','richData/rdrichvaluestructure.xml'),('rvr','richValueRel','richData/richValueRel.xml')]:
        ET.SubElement(relations,f'{{{P}}}Relationship',{'Id':id,'Type':'http://example.test/relationships/'+kind,'Target':target})
    parts['xl/_rels/workbook.xml.rels']=ET.tostring(relations)
    parts['xl/metadata.xml']=f'<metadata xmlns="{S}" xmlns:r="urn:rich"><metadataTypes><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE"><bk><r:rvb i="0"/></bk></futureMetadata><valueMetadata><bk><rc t="1" v="0"/></bk></valueMetadata></metadata>'.encode()
    parts['xl/richData/rdrichvalue.xml']=b'<rvData><rv s="0"><v>0</v></rv></rvData>'
    parts['xl/richData/rdrichvaluestructure.xml']=b'<rvStructures><s t="_localImage"><k n="_rvRel:LocalImageIdentifier"/></s></rvStructures>'
    parts['xl/richData/richValueRel.xml']=f'<richValueRels xmlns:r="{R}"><rel r:id="imageRel"/></richValueRels>'.encode()
    parts['xl/richData/_rels/richValueRel.xml.rels']=f'<Relationships xmlns="{P}"><Relationship Id="imageRel" Type="{R}/image" Target="../media/test.png"/></Relationships>'.encode()
    parts['xl/media/test.png']=png.read_bytes()
    with zipfile.ZipFile(p,'w') as z:
        for n,b in parts.items():z.writestr(n,b)
    return p

class GenericWorkbook(unittest.TestCase):
    def setUp(self):
        base=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version']);base.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.temp.name);self.path=fixture(self.root)
    def tearDown(self):self.temp.cleanup()
    def rewrite(self,part,change):
        with zipfile.ZipFile(self.path) as z:parts={n:z.read(n) for n in z.namelist()}
        parts[part]=change(parts[part])
        with zipfile.ZipFile(self.path,'w') as z:
            for n,b in parts.items():z.writestr(n,b)
    def test_in_cell_image_preserves_bytes_and_source(self):
        before=hashlib.sha256(self.path.read_bytes()).hexdigest();p=images.inventory(self.path);self.assertEqual(len(p['images']),1);i=p['images'][0]
        self.assertEqual((i['sheet'],i['cell'],i['kind'],i['width'],i['height']),('Sensors','F2','in_cell',18,12))
        r=images.extract({'path':self.path,'image_id':i['image_id'],'workbook_sha256':p['workbook_sha256'],'target':self.root/'extracted'})
        self.assertEqual(Path(r['path']).read_bytes(),(self.root/'reference.png').read_bytes());self.assertEqual(before,hashlib.sha256(self.path.read_bytes()).hexdigest())
    def test_regular_drawing_anchor(self):
        p=fixture(self.root,rich=False);i=images.inventory(p)['images'][0];self.assertEqual((i['sheet'],i['cell'],i['kind']),('Sensors','H3','drawing'))
    def test_changed_source_and_unknown_image_rejected(self):
        p=images.inventory(self.path)
        for key,value in [('image_id','image-nope'),('workbook_sha256','0'*64)]:
            args={'path':self.path,'image_id':p['images'][0]['image_id'],'workbook_sha256':p['workbook_sha256'],'target':self.root/'bad'};args[key]=value
            with self.assertRaises(ValueError):images.extract(args)
            self.assertFalse((self.root/'bad').exists())
    def test_external_image_not_fetched(self):
        self.rewrite('xl/richData/_rels/richValueRel.xml.rels',lambda b:b.replace(b'Target="../media/test.png"',b'Target="https://invalid.test/pixel.png" TargetMode="External"'))
        r=images.inventory(self.path);self.assertEqual(r['images'],[]);self.assertTrue(r['image_warnings'])
    def test_relationship_escape_rejected(self):
        self.rewrite('xl/richData/_rels/richValueRel.xml.rels',lambda b:b.replace(b'../media/test.png',b'../../../etc/passwd'))
        with self.assertRaisesRegex(ValueError,'leaves'):images.inventory(self.path)
    def test_negative_index_does_not_alias_last_record(self):
        self.rewrite('xl/metadata.xml',lambda b:b.replace(b'i="0"',b'i="-1"'))
        self.assertEqual(images.inventory(self.path)['images'],[])
    def test_duplicate_headers_still_require_explicit_mode(self):
        with self.assertRaisesRegex(ValueError,'headers'):workbook_io.extract(self.path,{'sheet':'Sensors','cell_range':'A1:D4'})
        with self.assertRaisesRegex(ValueError,'explicit'):workbook_io.extract(self.path,{'sheet':'Sensors','header_mode':'column_letters'})
    def test_raw_mode_keeps_first_row_missing_and_pairing(self):
        rows,fields,meta=workbook_io.extract(self.path,{'sheet':'Sensors','cell_range':'A2:D4','header_mode':'column_letters'})
        self.assertEqual(fields,['A','B','C','D']);self.assertEqual(rows[0],{'A':'0','B':'12','C':'0','D':'30'});self.assertEqual(rows[1]['B'],'');self.assertEqual(rows[1]['C'],'2');self.assertEqual(meta['data_start_row'],2)
    def test_raw_mode_respects_offset_and_empty_first_data_row(self):
        rows,fields,_=workbook_io.extract(self.path,{'sheet':'Sensors','cell_range':'C2:D4','header_mode':'column_letters'});self.assertEqual(fields,['C','D']);self.assertEqual(len(rows),3)
    def test_table_import_preserves_original_and_provenance(self):
        digest=hashlib.sha256(self.path.read_bytes()).hexdigest();r=table_io.import_table({'path':self.path,'target':self.root/'table','sheet':'Sensors','cell_range':'A2:D4','header_mode':'column_letters'})
        self.assertEqual(r['rows'],3);self.assertEqual(r['fields'],['A','B','C','D']);self.assertEqual(r['meta']['original_sha256'],digest);self.assertEqual(digest,hashlib.sha256(self.path.read_bytes()).hexdigest())
    def test_preview_identifies_images_without_inventing_measurements(self):
        r=workbook_io.preview({'path':self.path,'sheet':'Sensors'});self.assertEqual(r['cells'][1][5],'#VALUE!');self.assertEqual(r['images'][0]['cell'],'F2');self.assertIn('not source measurements',r['image_note'])

if __name__=='__main__':unittest.main(verbosity=2)
