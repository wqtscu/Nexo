"""Run the installed hooks in disposable repositories with Git network protocols disabled."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
OFFICIAL = "https://github.com/wqtscu/Nexo.git"
FORK = "git@github.com:alice/Nexo.git"
TASK = "codex/alice/test-task"
REF = f"refs/heads/{TASK}"
ZERO = "0" * 40


class TeamTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name) / "test repo"
        self.env = dict(HOME=tmp.name, TMPDIR=tmp.name, PATH=os.environ["PATH"], GIT_CONFIG_NOSYSTEM="1",
                        GIT_ALLOW_PROTOCOL="file", GIT_TERMINAL_PROMPT="0")
        scripts = self.repo / "scripts"
        scripts.mkdir(parents=True)
        for name in ("team.py", "repository_guard.py"):
            shutil.copyfile(SCRIPTS / name, scripts / name)
        self.git("init", "-q", "-b", "develop")
        self.git("config", "user.name", "Alice")
        self.git("config", "user.email", "alice@example.invalid")
        self.git("remote", "add", "origin", OFFICIAL)
        self.git("add", "scripts")
        self.git("commit", "-qm", "base")
        self.git("update-ref", "refs/remotes/origin/develop", "HEAD")
        self.base = self.git("rev-parse", "HEAD")
        self.git("checkout", "-qb", TASK)
        self.hooks = self.repo / ".git/hooks"

    def invoke(self, *args, stdin="", ok=True):
        proc = subprocess.run(args, cwd=self.repo, env=self.env, input=stdin, text=True,
                              capture_output=True, timeout=20)
        output = proc.stdout + proc.stderr
        self.assertNotIn("Traceback", output)
        self.assertEqual(proc.returncode == 0, ok, output)
        return proc.stdout.strip() if ok else output

    def git(self, *args, **kwargs):
        return self.invoke("git", *args, **kwargs)

    def install(self, login="alice", **kwargs):
        return self.invoke(sys.executable, "-B", "scripts/team.py", "setup", login, **kwargs)

    def push(self, refs, remote="origin", url=OFFICIAL, ok=True):
        return self.invoke(self.hooks / "pre-push", remote, url, stdin=refs, ok=ok)

    def commit_change(self):
        (self.repo / "note.txt").write_text("public example")
        self.git("add", "note.txt")
        self.git("commit", "-qm", "task")
        return self.git("rev-parse", "HEAD")

    def test_setup_is_repeatable_and_checks_the_index(self):
        self.install()
        self.install()
        for hook in ("pre-commit", "pre-push"):
            self.assertTrue(os.access(self.hooks / hook, os.X_OK))
        self.commit_change()
        synthetic = "sk-" + "a" * 42
        (self.repo / "note.txt").write_text(synthetic)
        self.git("add", "note.txt")
        (self.repo / "note.txt").write_text("working tree is clean")
        self.assertNotIn(synthetic, self.git("commit", "-qm", "unsafe", ok=False))

    def test_preserve_existing_hook(self):
        hook = self.hooks / "pre-push"
        hook.write_text("#!/bin/sh\nexit 7\n")
        hook.chmod(0o755)
        self.install(ok=False)
        self.assertEqual(hook.read_text(), "#!/bin/sh\nexit 7\n")

    def test_fork_adds_official_upstream_and_pushes_only_to_fork(self):
        self.git("remote", "set-url", "origin", FORK)
        self.install()
        self.install()
        self.assertEqual(self.git("remote", "get-url", "origin"), FORK)
        upstream = self.git("remote", "get-url", "upstream")
        self.assertIn(upstream.removesuffix(".git"), (
            OFFICIAL.removesuffix(".git"), "git@github.com:wqtscu/Nexo", "ssh://git@github.com/wqtscu/Nexo"))
        self.git("update-ref", "refs/remotes/upstream/develop", self.base)
        refs = f"{REF} {self.commit_change()} {REF} {ZERO}\n"
        self.push(refs, url=FORK)
        self.push(refs, remote="upstream", url=upstream, ok=False)
        self.git("remote", "set-url", "origin", OFFICIAL)
        self.push(refs, ok=False)

    def test_reject_other_fork_and_redact_untrusted_push_url(self):
        self.git("remote", "set-url", "origin", FORK)
        self.install("bob", ok=False)
        self.git("remote", "set-url", "origin", OFFICIAL)
        marker = "synthetic-credential"
        self.git("remote", "set-url", "--push", "origin", f"https://{marker}@github.com/wqtscu/Nexo.git")
        self.assertNotIn(marker, self.install(ok=False))

    def test_push_requires_same_branch_and_verified_destination(self):
        self.install()
        head = self.commit_change()
        valid = f"{REF} {head} {REF} {ZERO}\n"
        self.push(valid)
        self.push(f"HEAD {head} {REF} {self.base}\n")
        self.push(valid, remote="other", ok=False)
        self.push(valid, url="https://github.com.invalid/wqtscu/Nexo.git", ok=False)
        self.push(f"{REF} {head} {REF}-other {ZERO}\n", ok=False)
        self.push(f"(delete) {ZERO} {REF} {head}\n", ok=False)
        self.push(valid + f"{REF} {head} refs/heads/main {ZERO}\n", ok=False)
        divergent = self.git("commit-tree", "HEAD^{tree}", "-p", self.base, "-m", "remote work")
        self.push(f"{REF} {head} {REF} {divergent}\n", ok=False)

    def test_push_rejects_protected_and_other_developers_branches(self):
        self.install()
        head = self.commit_change()
        for branch in ("main", "develop", "codex/nexo-research-handoff", "codex/bob/test-task"):
            with self.subTest(branch=branch):
                self.git("checkout", "-qB", branch, head)
                ref = f"refs/heads/{branch}"
                self.push(f"{ref} {head} {ref} {ZERO}\n", ok=False)

    def test_linked_checkout_uses_the_same_hooks_and_blocks_direct_commits(self):
        self.install()
        folder = self.repo.parent / "linked repo"
        self.git("worktree", "add", "-q", "-b", "codex/alice/another", str(folder), self.base)
        self.git("-C", str(folder), "commit", "--allow-empty", "-qm", "permitted")
        self.git("checkout", "-q", "develop")
        self.git("commit", "--allow-empty", "-qm", "blocked", ok=False)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)

    def test_push_scans_intermediate_commits_even_after_deletion(self):
        (self.repo / ".env").write_text("synthetic")
        self.git("add", "-f", ".env")
        self.git("commit", "-qm", "accidentally added local file")
        self.git("rm", ".env")
        self.git("commit", "-qm", "remove local file")
        self.install()
        head = self.git("rev-parse", "HEAD")
        for previous in (ZERO, self.base):
            self.push(f"{REF} {head} {REF} {previous}\n", ok=False)


if __name__ == "__main__":
    unittest.main()
