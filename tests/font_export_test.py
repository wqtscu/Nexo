import sys,json,copy,subprocess,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import plot_engine as p
from exporter import bundle
ROOT=Path(__file__).resolve().parents[1]
class ArialExports(unittest.TestCase):
 def test_mixed_arial_scientific_symbols_and_cjk_reproduce_all_formats(self):
  c=json.loads((ROOT/'resources/recipes/nature_2025_rate.json').read_text())['config']
  c=p.merge_patch(c,{'style':{'legend_styles':{'*':{'marker':'*'}},'point_labels':{'enabled':True,'decimals':1,'rotation':90},'point_highlights':[{'series':'CPC','point_indices':[3],'color':'#ff0000','label':'异常'}]}})
  with tempfile.TemporaryDirectory(prefix='volt-font-') as tmp:
   root=Path(tmp);p.render(ROOT/'resources/samples/binder_rate.csv',c,root/'internal');bundle(root/'internal',root/'portable',['svg','pdf','png','pptx'])
   fonts=[f.name for f in (root/'portable/code/fonts').glob('*.ttf')];self.assertFalse(any('Arial' in f for f in fonts));self.assertIn('DejaVuSans.ttf',fonts)
   result=subprocess.run([sys.executable,str(root/'portable/code/reproduce.py'),'--verify'],capture_output=True,text=True)
   self.assertEqual(result.returncode,0,result.stdout+result.stderr)
if __name__=='__main__':unittest.main()
