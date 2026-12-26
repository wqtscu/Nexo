"""Exercise update rollback with isolated fake bundles; never touch /Applications."""
import importlib.util
import json
import plistlib
import zipfile
from pathlib import Path
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import uuid
ROOT = Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('installer',ROOT/'scripts/install-macos-local.py')
installer=importlib.util.module_from_spec(spec);spec.loader.exec_module(installer)
VERSION=json.loads((ROOT/'package.json').read_text())['version']
class LocalInstallTests(unittest.TestCase):
    def setUp(self):
        self.home=ROOT/f'build/v{VERSION}/installer-tests/{uuid.uuid4()}'
        self.home.mkdir(parents=True)
        self.stage,self.target,self.backup=[self.home/name for name in ['stage.app','target.app','backup.app']]
        for folder,text in [(self.stage,'new'),(self.target,'old')]:
            folder.mkdir();(folder/'payload').write_text(text)
    def test_promotion_keeps_rollback_until_caller_finishes(self):
        self.assertTrue(installer.promote(self.stage,self.target,self.backup,lambda p:self.assertEqual((p/'payload').read_text(),'new')))
        self.assertEqual((self.backup/'payload').read_text(),'old')
    def test_post_swap_verification_failure_restores_previous_app(self):
        def reject(_):raise RuntimeError('signature failed')
        with self.assertRaisesRegex(RuntimeError,'signature failed'):
            installer.promote(self.stage,self.target,self.backup,reject)
        self.assertEqual((self.target/'payload').read_text(),'old')
        self.assertEqual((self.stage/'payload').read_text(),'new')
        self.assertFalse(self.backup.exists())
    def test_refuses_existing_backup_without_touching_bundles(self):
        self.backup.mkdir()
        with self.assertRaises(RuntimeError):installer.promote(self.stage,self.target,self.backup,lambda _:None)
        self.assertEqual((self.target/'payload').read_text(),'old')
    def test_manifest_rejects_external_symlink(self):
        (self.stage/'linked').symlink_to(self.target/'payload')
        with self.assertRaises(RuntimeError):installer.files(self.stage)
    def test_metadata_probe_requires_identical_executable(self):
        bundled=self.stage/'runtime';reference=self.home/'trusted-runtime'
        bundled.write_bytes(b'identical');reference.write_bytes(b'identical')
        reference.chmod(0o700)
        self.assertEqual(installer.metadata_probe(bundled,reference),reference)
        reference.write_bytes(b'different')
        self.assertEqual(installer.metadata_probe(bundled,reference),bundled)
        reference.unlink()
        self.assertEqual(installer.metadata_probe(bundled,reference),bundled)
    def test_local_recovery_does_not_require_a_release_registry(self):
        root=self.home/'local';root.mkdir()
        (root/'package.json').write_text(json.dumps({'version':VERSION}))
        saved=root/f'build/v{VERSION}/install-recovery/current.json'
        saved.parent.mkdir(parents=True)
        saved.write_text(json.dumps({'version':VERSION,'archive':'recorded.zip'}))
        with patch.object(installer,'info',return_value={'CFBundleShortVersionString':VERSION}),patch.object(installer,'verify_portable_recovery',return_value={'verified':True}) as verify:
            self.assertEqual(installer.previous_archive(root,self.target),{'verified':True})
            verify.assert_called_once_with(root,self.target,json.loads(saved.read_text()))
    def portable_recovery_fixture(self):
        root=self.home/'release';root.mkdir();(root/'package.json').write_text(json.dumps({'version':VERSION}));(root/'releases').mkdir();(root/'releases/registry.json').write_text(json.dumps({'versions':{}}))
        contents=self.target/'Contents';contents.mkdir();(contents/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':installer.IDENTITY,'CFBundleExecutable':'Nexo','CFBundleShortVersionString':VERSION}))
        manifest=installer.files(self.target);output=root/f'outputs/v{VERSION}';output.mkdir(parents=True);build=root/f'build/v{VERSION}';build.mkdir(parents=True)
        receipt={'version':VERSION,'portable':True,'signatureVerified':True,'files':manifest,'sourceFiles':manifest,'signedCodeFiles':[]}
        (output/'mac-install.json').write_text(json.dumps(receipt))
        archive=build/'original.zip'
        with zipfile.ZipFile(archive,'w') as saved:
            for rel in manifest:saved.write(self.target/rel,installer.APP_NAME+'/'+rel)
        (output/'portable-archive.json').write_text(json.dumps({'archive':str(archive),'sha256':installer.digest(archive)}))
        return root,archive
    def test_same_version_recovery_freezes_exact_archive_and_receipt(self):
        root,archive=self.portable_recovery_fixture()
        with patch.object(installer,'verify_signature'):
            record=installer.capture_portable_recovery(root,self.target)
            (root/f'outputs/v{VERSION}/mac-install.json').write_text('new installer receipt')
            archive.unlink()
            result=installer.previous_archive(root,self.target)
        self.assertTrue(result['portable'])
        self.assertEqual(result['sha256'],record['sha256'])
        self.assertTrue((root/record['archive']).is_file())
    def test_portable_recovery_rejects_changed_installation(self):
        root,_=self.portable_recovery_fixture()
        with patch.object(installer,'verify_signature'):
            installer.capture_portable_recovery(root,self.target)
            (self.target/'payload').write_text('unexpected drift')
            with self.assertRaisesRegex(RuntimeError,'differs from its recorded'):
                installer.previous_archive(root,self.target)
    def test_portable_recovery_rejects_changed_manifest(self):
        root,_=self.portable_recovery_fixture()
        with patch.object(installer,'verify_signature'):
            record=installer.capture_portable_recovery(root,self.target)
            (root/record['installManifest']).write_text('{}')
            with self.assertRaisesRegex(RuntimeError,'manifest hash mismatch'):
                installer.previous_archive(root,self.target)
    def test_portable_recovery_rejects_changed_archive(self):
        root,_=self.portable_recovery_fixture()
        with patch.object(installer,'verify_signature'):
            record=installer.capture_portable_recovery(root,self.target)
            with (root/record['archive']).open('ab') as out:out.write(b'archive changed')
            with self.assertRaisesRegex(RuntimeError,'archive hash mismatch'):
                installer.previous_archive(root,self.target)
    def test_nested_code_is_signed_before_enclosing_app(self):
        main=self.stage/'Contents/MacOS/Nexo';nested=self.stage/'Contents/Resources/core/engine.dylib'
        for p in [main,nested]:p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'\xcf\xfa\xed\xfe'+b'synthetic MachO fixture')
        calls=[]
        def sign(args,**kwargs):calls.append(args[-1]);return SimpleNamespace(returncode=0,stderr='')
        with patch.object(installer.subprocess,'run',side_effect=sign):allowed=installer.sign_bundle(self.stage)
        self.assertEqual(calls,[str(nested),str(self.stage)])
        self.assertIn('Contents/MacOS/Nexo',allowed)
        self.assertIn(str(nested.relative_to(self.stage)),allowed)
    def test_signing_guard_rejects_unexpected_resource_edits(self):
        before={'Contents/MacOS/Nexo':{'sha256':'old'},'Contents/Resources/data.json':{'sha256':'untouched'}}
        good={**before,'Contents/MacOS/Nexo':{'sha256':'signed'}}
        installer.validate_signing_changes(before,good,installer.SEAL)
        with self.assertRaisesRegex(RuntimeError,'unexpected resource'):
            installer.validate_signing_changes(before,{**good,'Contents/Resources/data.json':{'sha256':'altered'}},installer.SEAL)
        with self.assertRaisesRegex(RuntimeError,'unexpected resource'):
            installer.validate_signing_changes(before,{**good,'Contents/Resources/injected.txt':{'sha256':'new'}},installer.SEAL)
if __name__=='__main__':unittest.main()
