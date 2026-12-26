import sys,unittest,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from lab_store import run
class Card(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'build');self.root=self.tmp.name
  self.pid=self.call('record',kind='project',payload={'name':'QA','template_id':'general'})['id']
 def tearDown(self):self.tmp.cleanup()
 def call(self,method,**p):return run({'root':self.root,'method':method,'params':p})
 def test_three_versions_trash_and_restore(self):
  r=self.call('record',kind='experiment',project_id=self.pid,payload={'name':'QA','notes':'','userCard':{'fields':[{'key':'temperature','label':'温度','type':'number','unit':'℃'}],'values':{}}})
  for i in range(6):r=self.call('record',kind=r['kind'],project_id=self.pid,id=r['id'],expected_revision=r['revision'],payload={**r['payload'],'notes':str(i)})
  self.assertEqual([x['revision'] for x in self.call('history',project_id=self.pid,id=r['id'])['revisions']],[5,6,7])
  self.call('trash',project_id=self.pid,id=r['id'],expected_revision=r['revision'])
  self.assertNotIn(r['id'],[x['id'] for x in self.call('state',project_id=self.pid)['records']])
  self.call('trash_restore',project_id=self.pid,id=r['id']);self.assertIn(r['id'],[x['id'] for x in self.call('state',project_id=self.pid)['records']])
 def test_invalid_cards_rejected(self):
  for card in [{'fields':[]},{'fields':[{'key':'t','label':'温度','type':'number'}],'values':{'t':'八百'}},{'fields':[{'key':'t','label':'温度','type':'number'}],'values':{'unknown':1}}]:
   with self.assertRaises(ValueError):self.call('record',kind='experiment',project_id=self.pid,payload={'name':'Bad','userCard':card})
if __name__=='__main__':unittest.main()
