#!/usr/bin/env python3
"""Check Git blobs, including forced additions. Never print matched contents."""
import argparse
from pathlib import PurePosixPath
import re
import subprocess
import sys
import unicodedata

DENIED = {
    "private", "node_modules", ".venv", ".cache", "__pycache__", "native-data", "workflow-data",
    "user-data", "test-data", "deployment", "retained-data", ".ssh", ".aws", ".codex", ".secrets",
    "xcuserdata", ".git", ".gnupg", "keychains",
}
LOCAL = {"work", "build", "outputs", "releases", "runtime", "demo", "exports", "dist"}
CREDENTIALS = (
    "model-keys.json", "credentials-chatgpt.json", "sync-relay.json", "secrets.json",
    "auth.json", "credentials.json", "id_rsa", "id_ed25519", ".netrc", ".npmrc",
)
SECRET = re.compile(
    rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{24,}"
    rb"|\b(?:sk-(?:ant-)?|github_pat_|gh[pousr]_|nexo_|xox[baprs]-)[A-Za-z0-9_-]{20,}"
    rb"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{32,}"
    rb"|(?i:\b(?:https?|postgres(?:ql)?|mongodb)://[^\s/:@]{1,80}:[^\s/@]{8,100}@)"
)
LITERAL = re.compile(
    rb'''(?i)\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|password)\b['"]?\s*[:=]\s*['"](?:Bearer )?([A-Za-z0-9_+.=/~-]{12,})['"]'''
)
# Public test doubles and documentation examples are not credentials. Token prefixes above always apply.
PLACEHOLDER = re.compile(rb"(?i)(?:^|[-_])(?:test|fake|demo|synthetic|mock|dummy|example|fixture|placeholder|invalid|redacted|offline)(?:[-_]|$)")
PRIVATE_PATH = re.compile(rb"(?i)(?:/Users/|[A-Z]:[\\/]+Users[\\/]+)(?!shared[\\/]|test[\\/]|example[\\/]|lab[\\/])[^/\\\s]{1,80}[\\/]+(?:Desktop|Documents|Downloads|Library|[.]codex)[\\/]")


def forbidden(name):
    p = PurePosixPath(name.casefold())
    n = p.name
    return (
        p.parts[0] in LOCAL or any(part in DENIED or part.startswith(("node_modules ", "user-data ")) for part in p.parts)
        or (n == ".env" or n.startswith(".env.")) and n != ".env.example"
        or any(n == x or n.startswith(x + ".") for x in CREDENTIALS)
        or n.endswith((".env", ".env.local", ".local.json", ".key", ".pem", ".p12", ".pfx", ".keychain-db",
                       ".db", ".db-wal", ".db-shm", ".log", ".xcuserstate", ".zip", ".bundle", ".tar.gz"))
        or ".sqlite" in n or n == ".ds_store"
    )


def violations(name, data):
    if data.startswith(b"SQLite format 3\0"):
        yield "database contents"
    if SECRET.search(data):
        yield "possible embedded credential"
    if b"\0" not in data:
        if any(not PLACEHOLDER.search(m[1]) for m in LITERAL.finditer(data)):
            yield "possible hardcoded credential"
        if PRIVATE_PATH.search(data):
            yield "personal absolute path"


def check(root, revision=None):
    args = ["ls-tree", "-r", "-z", revision] if revision else ["ls-files", "--stage", "-z"]
    raw = subprocess.check_output(["git", *args], cwd=root)
    seen, errors = {}, []
    with subprocess.Popen(["git", "cat-file", "--batch"], cwd=root, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as git:
        for entry in filter(None, raw.decode("utf-8").split("\0")):
            meta, name = entry.split("\t", 1)
            mode, a, b = meta.split()
            oid = b if revision else a
            if mode not in {"100644", "100755"} or (not revision and b != "0"):
                errors.append(f"{name}: link, submodule or unresolved index")
                continue
            if forbidden(name):
                errors.append(f"{name}: private data, credentials or local artifacts")
            for part in [*PurePosixPath(name).parents, PurePosixPath(name)]:
                key = unicodedata.normalize("NFC", str(part)).casefold()
                if seen.setdefault(key, part) != part:
                    errors.append(f"{name}: case or Unicode collision with {seen[key]}")
                    break
            git.stdin.write(oid.encode() + b"\n")
            git.stdin.flush()
            info = git.stdout.readline().split()
            if len(info) != 3 or info[1] != b"blob":
                errors.append(f"{name}: missing blob")
                continue
            length = int(info[2])
            if length >= 100 * 1024 * 1024:
                errors.append(f"{name}: GitHub file size limit")
                git.terminate()
                break
            data = git.stdout.read(length)
            if len(data) != length or git.stdout.read(1) != b"\n":
                raise RuntimeError("incomplete Git blob")
            errors.extend(f"{name}: {reason}" for reason in violations(name, data))
        git.stdin.close()
    if git.returncode and not errors:
        raise RuntimeError("git cat-file failed")
    return errors


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    ap.add_argument("--revision", type=lambda ref: ref if re.fullmatch(r"[0-9a-f]{40}|HEAD", ref)
                    else ap.error("use HEAD or a full commit id"))
    opts = ap.parse_args()
    failures = check(opts.root, opts.revision)
    for error in failures:
        print(error, file=sys.stderr)
    print("Repository check: " + ("FAILED" if failures else "passed"))
    sys.exit(bool(failures))
