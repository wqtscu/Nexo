"""Check the Store build preflight with synthetic signing identities and profiles."""
import datetime
import hashlib
import importlib.util
from pathlib import Path
import plistlib
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('nexo_store_build', ROOT / 'macOS/store/build.py')
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)


class StoreProfileTests(unittest.TestCase):
    def setUp(self):
        self.prefix = 'FIXTEAM123'
        self.certificate = b'synthetic distribution certificate'
        self.digest = hashlib.sha1(self.certificate).hexdigest()
        self.args = SimpleNamespace(
            bundle_id='studio.nexo.fixture', profile='synthetic.provisionprofile',
            app_identity='Apple Distribution: Nexo Fixture (FIXTEAM123)',
            installer_identity='3rd Party Mac Developer Installer: Nexo Fixture (FIXTEAM123)',
            support_url='https://example.org/support', privacy_policy_url='https://example.org/privacy',
        )
        self.profile = {
            'Platform': ['OSX'], 'TeamIdentifier': [self.prefix], 'ApplicationIdentifierPrefix': [self.prefix],
            'ExpirationDate': datetime.datetime(2099, 1, 1), 'DeveloperCertificates': [self.certificate],
            'Entitlements': {'com.apple.developer.team-identifier': self.prefix,
                             'com.apple.application-identifier': self.prefix + '.' + self.args.bundle_id},
        }

    def validate(self):
        parent = ROOT / 'build/store'
        parent.mkdir(parents=True, exist_ok=True)
        identities = {self.args.app_identity: {self.digest}, self.args.installer_identity: {'9' * 40}}
        cms = subprocess.CompletedProcess([], 0, stdout=plistlib.dumps(self.profile))
        with tempfile.TemporaryDirectory(dir=parent) as work, patch.object(store, 'installed_identities', return_value=identities), patch.object(store, 'run', return_value=cms):
            file, certificate = store.distribution(self.args, Path(work))
            self.assertEqual(certificate, self.digest)
            return plistlib.loads(file.read_bytes())

    def test_store_profiles_preserve_the_authorized_prefix_and_team(self):
        for prefix in (self.prefix, 'OLDERID123'):
            with self.subTest(prefix=prefix):
                app_id = prefix + '.' + self.args.bundle_id
                self.profile['ApplicationIdentifierPrefix'] = [prefix]
                self.profile['Entitlements']['com.apple.application-identifier'] = app_id
                entitlements = self.validate()
                self.assertEqual(entitlements['com.apple.application-identifier'], app_id)
                self.assertEqual(entitlements['com.apple.developer.team-identifier'], self.prefix)

    def test_wrong_distribution_channel_or_platform(self):
        for field in ({'ProvisionedDevices': ['some Mac']}, {'ProvisionsAllDevices': True},
                      {'Platform': ['iOS']}, {'ApplicationIdentifierPrefix': ['OTHERABCDE']},
                      {'TeamIdentifier': ['OTHERABCDE']}):
            with self.subTest(field=field), patch.dict(self.profile, field), self.assertRaises(ValueError):
                self.validate()


if __name__ == '__main__':
    unittest.main()
