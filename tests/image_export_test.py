"""Default export preserves pixels/independent vector components and embeds source credits."""
import unittest,tempfile,sys,json,xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import plot_engine as p
from exporter import images
class ImageExportTests(unittest.TestCase):
 def test_only_png_svg_preserve_pixels_vector_objects_and_source_notices(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp);src=root/'version';dst=root/'images'
   p.render(ROOT/'resources/faraday_rate_curves.csv',p.merge_patch(p.DEFAULT,{'plot_type':'rate','style':{'legend_styles':{'*':{'marker':'*'}},'point_labels':{'enabled':True},'point_highlights':[{'series':'LG_M50_cell02','point_indices':[3],'color':'#ff0000','label':'异常'}]}}),src)
   images(src,dst,['png','svg']);self.assertEqual(sorted(f.name for f in dst.iterdir()),['figure.png','figure.svg'])
   with Image.open(src/'figure.png') as original,Image.open(dst/'figure.png') as exported:
    self.assertEqual(original.tobytes(),exported.tobytes());self.assertIn('CC-BY',exported.info['Attribution']);self.assertAlmostEqual(exported.info['dpi'][0],600,places=1)
   ns='{http://www.w3.org/2000/svg}';original=ET.parse(src/'figure.svg');exported=ET.parse(dst/'figure.svg')
   self.assertFalse(any(e.tag in (ns+'image',ns+'use') for e in exported.iter()));self.assertTrue(any(e.tag==ns+'text' and e.text=='异常' for e in exported.iter()))
   for tag in ['path','text']:
    self.assertEqual([ET.tostring(e) for e in original.iter(ns+tag)],[ET.tostring(e) for e in exported.iter(ns+tag)])
   self.assertIn('CC-BY',(dst/'figure.svg').read_text());self.assertIn('point_highlight_0_0',(dst/'figure.svg').read_text())
   (src/'plot_data.csv').write_text('tampered')
   with self.assertRaisesRegex(ValueError,'一致性'):images(src,root/'bad',['png','svg'])
   self.assertFalse((root/'bad').exists())
if __name__=='__main__':unittest.main(verbosity=2)
