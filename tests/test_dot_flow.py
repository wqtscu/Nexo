"""Offline negative tests. Use disposable data, not the logged-in account or git working copy."""
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import dot_flow as flow
import repository_guard as guard

REV = "b" * 40


def example(lane):
    return dict(schema=1, commit=REV, lane=lane, real=False, system=flow.SYSTEMS[lane][0],
                status="passed", passed=list(flow.LANES[lane]), utc="2026-01-01T12:00:00Z",
                elapsed=12, package="a" * 64 if lane == "windows" else None)


class Checks(unittest.TestCase):
    def test_no_private_directories_or_bundled_profiles(self):
        for path in ["private/a", "test-data/raw.csv", ".env.prod", "m/credentials-chatgpt.json.old",
                     "exports/report.txt", "x/.aws/config", "demo/meeting.wav", "settings.LOCAL.json",
                     "K/test.SQLite-wal", "build/qa/log", "profile/credentials.json", "scratch/id_rsa"]:
            self.assertTrue(guard.forbidden(path), path)
        for path in ["windows/host/CredentialVault.cs", "app/runtime/secrets.cjs", "windows/isolation/runtime.index"]:
            self.assertFalse(guard.forbidden(path), path)

    def test_forced_secret_and_link_are_rejected_in_index_without_disclosure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                return subprocess.check_output(["git", *args], cwd=tmp)
            git("init", "-q")
            key = "sk-" + "q" * 45
            (root / "example.txt").write_text("x" * 4200000 + "\n" + key)
            git("add", "example.txt")
            (root / "example.txt").write_text("working file is clean")
            if os.name != "nt":
                (root / "link").symlink_to("example.txt")
                git("add", "link")
            errors = "\n".join(guard.check(root))
            self.assertIn("possible embedded credential", errors)
            self.assertNotIn(key, errors)
            if os.name != "nt":
                self.assertIn("link:", errors)

    def test_environment_is_filtered(self):
        with patch.dict(os.environ, dict(NEXO_QA_OPENAI_KEY="sentinel", NODE_OPTIONS="sentinel",
                                         GITHUB_TOKEN="sentinel", PYTHONPATH="sentinel", PSMODULEPATH="sentinel")):
            self.assertNotIn("sentinel", flow.environment().values())

    def test_native_build_uses_inbox_powershell_and_modules(self):
        sdk = Path(__file__).resolve()
        root = sdk.parent
        pshome = root / "System32/WindowsPowerShell/v1.0"
        env = {"SYSTEMROOT": str(root), "PSMODULEPATH": "unrelated-modules"}
        with patch.dict(os.environ, NEXO_WEBVIEW2_SDK=str(sdk)), patch.object(flow, "run") as run:
            flow.windows_host(root, env, same=False)
        self.assertEqual(run.call_count, 3)
        for call in run.call_args_list:
            _, child, exe, *args = call.args
            self.assertEqual(exe, pshome / "powershell.exe")
            self.assertEqual(child["PSMODULEPATH"], str(pshome / "Modules"))
            self.assertIn("-NoProfile", args)

    def test_reject_wrong_ref_missing_steps_unknown_fields_or_cross_platform(self):
        for bad in [dict(commit="0"*40), dict(passed=["guard"]), dict(raw="local data"), dict(system="Linux"),
                    dict(package=None), dict(passed=list(reversed(flow.LANES["windows"])))]:
            with self.assertRaises(ValueError):
                flow.validate({**example("windows"), **bad}, REV, "windows")

    def test_rehearsal_missing_device_and_duplicates_never_pass(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            paths = []
            for lane in flow.LANES:
                path = Path(tmp) / (lane + ".json")
                path.write_text(json.dumps(example(lane)))
                paths.append(path)
            self.assertEqual(flow.summarize(REV, paths), 0)
            self.assertEqual(flow.summarize(REV, paths, True), 1)
            self.assertEqual(flow.summarize(REV, paths[:-1]), 1)
            with self.assertRaises(ValueError):
                flow.summarize(REV, paths + paths[:1])
            paths[0].write_text(json.dumps(dict(example("cloud"), system="Darwin")))
            self.assertEqual(flow.summarize(REV, paths), 1)

    def test_untrusted_windows_base_is_never_extracted(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "src"
            with self.assertRaises(flow.Blocked):
                flow.windows_base(target, Path(__file__))
            self.assertFalse(target.exists())


if __name__ == "__main__":
    unittest.main()
