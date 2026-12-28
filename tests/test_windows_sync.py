"""Offline checks for the Windows package / Git comparison."""
import runpy
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
SYNC = runpy.run_path(str(ROOT / "scripts/verify_windows_sync.py"))
digest = SYNC["digest"]


class WindowsSync(unittest.TestCase):
    def test_remote_is_exact_and_branch_specific(self):
        sha = "a" * 40
        branch = "codex/alice/fix-reader"
        reply = f"{sha}\trefs/heads/{branch}\n".encode()
        SYNC["verify_remote"](sha, branch, reply)
        for value in (b"", reply.replace(b"aaa", b"bbb"), reply + reply, reply.replace(b"alice", b"bob")):
            with self.assertRaises(ValueError):
                SYNC["verify_remote"](sha, branch, value)

    def test_packaged_modules_and_renames(self):
        for path in ("windows/host/Policy.cs", "windows/ui/reader.js", "app/desktop.cjs",
                     "shared/tests/research-space.test.cjs", "package.json"):
            self.assertTrue(SYNC["source_path"](path))
        for path in ("shared/tests/other.test.cjs", "docs/guide.md", "windows/build/tmp.cjs",
                     "macOS/Sources/App/Bridge.swift", "windows/.private/code.cjs"):
            self.assertFalse(SYNC["source_path"](path))
        self.assertEqual(SYNC["RENAMED"]["README.md"], "windows/README.md")

    def test_compare_exact_blobs_and_bound_helpers(self):
        p = SYNC["PACKAGE"]
        binary = b"MZ" + bytes(64)
        values = {
            "windows/文献.md": "原文\n".encode(),
            p["ISOLATE_MODULE"]: b"const isolationSHA256 = 'UNBOUND_NEXO_ISOLATE';",
            p["ACCOUNT_MODULE"]: b"const pin='__NEXO_ACCOUNT_SHA256__';",
        }
        manifest = {k: digest(v) for k, v in values.items()}
        for key, bind in ((p["ISOLATE_MODULE"], p["isolation_module"]),
                          (p["ACCOUNT_MODULE"], p["account_module"])):
            manifest[key] = digest(bind(values[key], binary))
        paths = {name: str(i).encode() for i, name in enumerate(values)}
        response = b"".join(paths[k] + b" blob %d\n" % len(v) + v + b"\n" for k, v in values.items())
        check = SYNC["compare_sources"]
        with patch.dict(check.__globals__, git=lambda *args, **kwargs: response):
            check(paths, manifest, lambda _: binary)
            for bad in ({}, {**manifest, "windows/stale.js": digest(b"old")},
                        {**manifest, "windows/文献.md": digest(b"changed")}):
                with self.assertRaises(ValueError):
                    check(paths, bad, lambda _: binary)
            with self.assertRaises(ValueError):
                check(paths, manifest, lambda _: binary + b"changed")

    def test_extra_missing_changed_files_and_replaced_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "windows").mkdir()
            data, sums = root / "windows/ui.js", root / "SHA256SUMS"
            data.write_bytes(b"one")
            sums.write_bytes(b"manifest")
            compare = SYNC["compare_install"]
            args = root, {"windows/ui.js": digest(b"one")}, digest(b"manifest")
            compare(*args)
            sums.write_bytes(b"another")
            with self.assertRaises(ValueError):
                compare(*args)
            sums.write_bytes(b"manifest")
            extra = root / "stale.js"
            extra.write_bytes(b"older")
            with self.assertRaises(ValueError):
                compare(*args)
            extra.unlink()
            data.write_bytes(b"two")
            with self.assertRaises(ValueError):
                compare(*args)
            data.unlink()
            with self.assertRaises(ValueError):
                compare(*args)

    @unittest.skipUnless(shutil.which("node"), "Node required for Windows status checks")
    def test_wrong_revision_or_incomplete_acceptance(self):
        report = dict(version="0.0.0", files=2, manifestSHA256="expected", checks=[], arch="x64",
                      finished="now", **{"pass": True})
        for manifest in ("different", "expected"):
            with self.assertRaises(ValueError):
                SYNC["compare_report"](report, report["version"], manifest, 2)


if __name__ == "__main__":
    unittest.main()
