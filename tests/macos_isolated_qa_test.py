"""Filesystem-only isolation guard tests; no application launch/signing/network."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('isolated_qa', ROOT / 'scripts/prepare-macos-isolated-qa.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


class IsolationGuards(unittest.TestCase):
    def test_protected_desktop_rejected(self):
        with self.assertRaises(ValueError):
            qa.safe_destination(Path.home() / 'Desktop/qa')

    def test_root_itself_rejected(self):
        with self.assertRaises(ValueError):
            qa.safe_destination(qa.QA_BASE)

    def test_outside_dedicated_root_rejected(self):
        with self.assertRaises(ValueError):
            qa.safe_destination(Path('/tmp/qa'))

    def test_named_child_allowed(self):
        self.assertEqual(qa.safe_destination(qa.QA_BASE / 'v0.53.0/test'),
                         (qa.QA_BASE / 'v0.53.0/test').resolve())

    def test_name_traversal_rejected_before_writes(self):
        with self.assertRaises(ValueError):
            qa.prepare('../escape')

    def test_existing_directory_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            test_home = Path(folder) / 'test-home'
            with patch.object(qa, 'QA_BASE', Path(folder)), patch.object(qa.Path, 'home', return_value=test_home):
                version = qa.json.loads((ROOT / 'package.json').read_text())['version']
                existing = Path(folder) / ('v' + version) / 'existing'
                existing.mkdir(parents=True)
                marker = existing / 'keep.txt'
                marker.write_text('unchanged')
                with self.assertRaisesRegex(ValueError, 'Existing QA'):
                    qa.prepare('existing')
                self.assertEqual(marker.read_text(), 'unchanged')

    def test_source_symlinks_not_followed(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / 'source'
            source.mkdir()
            (source / 'outside').symlink_to(root)
            with self.assertRaisesRegex(ValueError, 'symlink'):
                qa.copy_sources(source, root / 'destination')
            self.assertFalse((root / 'destination').exists())

    def test_failed_dependency_copy_leaves_name_available_for_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            with patch.object(qa, 'QA_BASE', base), patch.object(qa.Path, 'home', return_value=base / 'home'), \
                 patch.object(qa, 'CORE', base / 'missing-portable-core'), \
                 patch.object(qa, 'populate', side_effect=OSError('copy failed')) as populate:
                with self.assertRaisesRegex(OSError, 'copy failed'):
                    qa.prepare('retry')
                target, _, portable_install = populate.call_args.args
                self.assertFalse(portable_install)
                self.assertFalse(target.exists())


if __name__ == '__main__':
    unittest.main()
