"""Destructive retention is tested only inside disposable, versioned fixtures."""
from unittest.mock import patch
import importlib.util,json,shutil,unittest,zipfile,hashlib
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('retention',ROOT/'scripts/version-retention.py')
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
class RetentionTests(unittest.TestCase):
 def setUp(self):
  self.home=ROOT/('build/v'+json.loads((ROOT/'package.json').read_text())['version'])/'retention-tests'/self._testMethodName
  if self.home.exists():shutil.rmtree(self.home)
  self.home.mkdir(parents=True);r.ROOT=self.home;r.REGISTRY=self.home/'releases/registry.json'
  (self.home/'package.json').write_text('{"version":"0.23.0"}')
  self.reg={'versions':{v:{'artifacts':['build/v'+v]} for v in ['0.20.0','0.21.0','0.22.0','0.23.0']}}
  for v in self.reg['versions']:
   p=self.home/('build/v'+v);p.mkdir(parents=True);(p/'data.txt').write_text(v)
  r.save(r.REGISTRY,self.reg)
 def tearDown(self):shutil.rmtree(self.home)
 def test_one_historical_release_and_exact_deletion(self):
  plan=r.plan(self.reg,'0.23.0');self.assertEqual(plan['keep'],['0.23.0','0.22.0'])
  native=self.home/'native-data';native.mkdir();(native/'keep.txt').write_text('user content')
  result=r.apply_plan(plan);self.assertTrue(result['allTargetsAbsent'])
  self.assertTrue((self.home/'build/v0.22.0/data.txt').exists());self.assertTrue((self.home/'build/v0.23.0/data.txt').exists())
  self.assertFalse((self.home/'build/v0.21.0').exists())
  self.assertEqual((native/'keep.txt').read_text(),'user content')
  self.assertEqual(len(json.loads((self.home/'outputs/retention/history.json').read_text())),1)
 def test_protected_and_out_of_scope(self):
  for rel in ['native-data','user-data','Android','sync','work/rietveld15','resources','app','outputs/retention','releases/registry.json','build/../native-data','/tmp/test','shared']:
   with self.subTest(rel=rel),self.assertRaises(ValueError):r.safe_target(rel)
 def test_symlink_target_and_parent(self):
  (self.home/'build/link').symlink_to(self.home/'build/v0.22.0',target_is_directory=True)
  for p in ['build/link','build/link/data.txt']:
   with self.assertRaises(ValueError):r.safe_target(p)
 def test_modified_target_aborts_all_deletions(self):
  plan=r.plan(self.reg,'0.23.0');(self.home/'build/v0.20.0/data.txt').write_text('changed after scan')
  with self.assertRaisesRegex(RuntimeError,'changed since scan'):r.apply_plan(plan)
  self.assertTrue((self.home/'build/v0.20.0').exists())
 def test_live_workspace_reference_aborts(self):
  native=self.home/'Library/Application Support/Nexo/native-data';native.mkdir(parents=True);(native/'sessions.json').write_text(json.dumps([{'path':str(self.home/'build/v0.20.0/data.txt')}]).replace('/','\\/'))
  with patch.object(Path,'home',return_value=self.home), self.assertRaisesRegex(RuntimeError,'referenced'):r.apply_plan(r.plan(self.reg,'0.23.0'))
  self.assertTrue((self.home/'build/v0.21.0').exists())
 def test_unregistered_portable_releases_are_discovered(self):
  r.REGISTRY.unlink();discovered=r.state();self.assertEqual(set(discovered['versions']),set(self.reg['versions']))
  self.assertEqual(r.plan(discovered,'0.23.0')['keep'],['0.23.0','0.22.0'])
 def test_compressed_workspace_reference_aborts(self):
  import gzip
  native=self.home/'Library/Application Support/Nexo/native-data';native.mkdir(parents=True)
  (native/'sessions.json.gz').write_bytes(gzip.compress(json.dumps([{'path':str(self.home/'build/v0.20.0/data.txt')}]).encode()))
  with patch.object(Path,'home',return_value=self.home), self.assertRaisesRegex(RuntimeError,'referenced'):r.apply_plan(r.plan(self.reg,'0.23.0'))
 def test_current_version_changed_aborts(self):
  plan=r.plan(self.reg,'0.23.0');(self.home/'package.json').write_text('{"version":"0.24.0"}')
  with self.assertRaisesRegex(RuntimeError,'Version changed'):r.apply_plan(plan)
 def test_overlapping_retained_artifact_is_protected(self):
  self.reg['versions']['0.20.0']['artifacts']=['build'];plan=r.plan(self.reg,'0.23.0')
  self.assertFalse(any(p['path']=='build' for p in plan['targets']))
 def test_failed_build_does_not_prune(self):
  with self.assertRaises(RuntimeError):r.checkpoint()
  self.assertTrue((self.home/'build/v0.20.0').exists())
 def test_checkpoint_archive_verified(self):
  import plistlib
  app=self.home/r.BUILT_APP/'Contents';app.mkdir(parents=True)
  (self.home/'macOS').mkdir()
  (self.home/'macOS/test-notebook-workflow.sh').write_text('#!/bin/zsh\n# isolated test fixture\n')
  (self.home/'macOS/test-database-context.sh').write_text('#!/bin/zsh\n# isolated database workflow fixture\n')
  (app/'Info.plist').write_bytes(plistlib.dumps({'CFBundleShortVersionString':'0.23.0'}));(app/'test-binary').write_bytes(b'fixture only')
  (self.home/'native-data').mkdir();(self.home/'native-data/secret.txt').write_text('excluded')
  (self.home/'app').mkdir();(self.home/'app/model-keys.json').write_text('private token')
  reg,version=r.checkpoint();entry=reg['versions'][version];archive=self.home/entry['checkpoint']
  self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(),entry['sha256'])
  with zipfile.ZipFile(archive) as z:
   self.assertIsNone(z.testzip());self.assertFalse(any('native-data' in n or n.endswith('model-keys.json') for n in z.namelist()));self.assertIn('macOS/test-notebook-workflow.sh',z.namelist());self.assertIn('macOS/test-database-context.sh',z.namelist())
   for f in json.loads(z.read('RELEASE-MANIFEST.json'))['files']:self.assertEqual(hashlib.sha256(z.read(f['path'])).hexdigest(),f['sha256'])
if __name__=='__main__':unittest.main(verbosity=2)
