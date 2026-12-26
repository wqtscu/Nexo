import json,sys,tempfile,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import research_engine,table_io,plot_engine

class ResearchRenderRegression(unittest.TestCase):
 def test_overlay_uses_custom_labels_and_preserves_source_titles(self):
  build=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version'])
  with tempfile.TemporaryDirectory(dir=build) as tmp:
   root=Path(tmp)
   inputs=[]
   for name,label,values in [('reference','Control',[2,4]),('treated','Treatment',[3,6])]:
    source=root/(name+'.csv')
    source.write_text('x,y\n'+'\n'.join(f'{x},{value}' for x,value in enumerate(values,1))+'\n')
    inputs.append(dict(path=str(source),dataset_id=name,label=label))
   config=research_engine.merge(plot_engine.DEFAULT,{'plot_type':'line','mapping':{'x':'x','y':['y']}})
   result=research_engine.render({'inputs':inputs,'path':inputs[0]['path'],'out':str(root/'out')},config)
   self.assertEqual([series['key'] for series in result['project']['series']],['1 Control · y','2 Treatment · y'])
   self.assertEqual([source['label'] for source in result['project']['inputs']],['Control','Treatment'])
   self.assertEqual(json.loads((root/'out'/'metadata.json').read_text())['title'],'reference')

 def test_fit_remains_a_line_and_inherits_group_colour_without_explicit_fit_style(self):
  with tempfile.TemporaryDirectory(dir=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version'])) as tmp:
   root=Path(tmp);source=root/'source.csv';source.write_text('group,x,y\nA,1,2\nA,2,4\nA,3,6\nB,1,3\nB,2,5\nB,3,7\n')
   imported=table_io.import_table({'path':str(source),'target':str(root/'data')})
   config={'plot_type':'scatter','mapping':{'x':'x','y':['y'],'group':'group'},'analysis':{'fit':'linear'},'style':{'colors':{'A':'#E69F00','B':'#0072B2'},'series_styles':{'A':{'line_style':'none','marker':'o'},'B':{'line_style':'none','marker':'^'}},'legend':'lower center','legend_bbox':[.5,1.02]}}
   research_engine.render({'path':imported['path'],'out':str(root/'out'),'metadata':imported['metadata']},research_engine.merge(plot_engine.DEFAULT,config))
   scene=json.loads((root/'out/interaction.json').read_text());curves={o['series']:o for o in scene['objects'] if o['kind']=='curve'}
   for group,colour in [('A','#E69F00'),('B','#0072B2')]:
    self.assertFalse(curves[group]['connected']);fit=curves[group+' · OLS fit'];self.assertTrue(fit['connected']);self.assertEqual(fit['current_style']['color'].upper(),colour)
   axes=next(o for o in scene['objects'] if o['kind']=='axes')['bounds'];legend=next(o for o in scene['objects'] if o['kind']=='legend')['bounds']
   self.assertGreaterEqual(legend[1],0);self.assertLessEqual(legend[1]+legend[3],axes[1]+.001)

if __name__=='__main__':unittest.main()
