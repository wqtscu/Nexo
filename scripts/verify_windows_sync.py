#!/usr/bin/env python3
"""Check a Windows test installation against its ZIP, Git tree and live upstream."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import stat
import subprocess
from zipfile import ZipFile, BadZipFile

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = runpy.run_path(str(ROOT / "windows/package.py"))
TEAM = runpy.run_path(str(ROOT / "scripts/team.py"))
RENAMED = {"README.md": "windows/README.md", "AGENTS.md": "windows/CODEX.md"}
RESTORED = {name for key in ("astronomy", "climatology", "geophysics")
            for name in (f"resources/studies/{key}/data.csv", f"resources/agent-catalog/{key}.nexoagent")}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def git(*args, data=None):
    result = subprocess.run(["git", "--no-replace-objects", *args], cwd=ROOT, input=data,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90,
                            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    require(result.returncode == 0, f"Git {args[0]} 未完成，请检查当前分支和远端连接。")
    return result.stdout


def snapshot(offline):
    require(not git("status", "--porcelain", "--untracked-files=normal", "-z"), "工作区有未提交改动。")
    branch = git("symbolic-ref", "--short", "HEAD").decode().strip()
    commit = git("rev-parse", "--verify", "HEAD").decode().strip()
    if not offline:
        owner = TEAM["remote_owner"]("origin")
        require(owner == TEAM["OWNER"] or owner == TEAM["setting"]("nexo.login").lower(),
                "origin 与协作配置不一致。")
        upstream = git("rev-parse", "--abbrev-ref", "@{upstream}").decode().strip()
        require(upstream == "origin/" + branch, "请核对同名上游分支。")
        require(git("rev-parse", "@{upstream}").decode().strip() == commit, "本地上游记录与 HEAD 不一致。")
        verify_remote(commit, branch, git("ls-remote", "--heads", "origin", "refs/heads/" + branch))
    return branch, commit


def verify_remote(commit, branch, output):
    require(output.decode().splitlines() == [commit + "\trefs/heads/" + branch],
            "GitHub 同名分支与 HEAD 不一致。")


def source_path(name):
    if name in PACKAGE["FILES"]:
        return True
    parts = name.split("/")
    return (parts[0] in PACKAGE["MODULES"] and not name.startswith("shared/tests/") and
            not any(p.startswith(".") or p.casefold() in PACKAGE["IGNORE_DIR"] for p in parts[:-1]) and
            not parts[-1].startswith(".") and parts[-1].casefold() not in PACKAGE["IGNORE_FILE"] and
            not parts[-1].casefold().endswith(PACKAGE["IGNORE_EXT"]))


def tracked(commit):
    paths = {}
    for record in git("ls-tree", "-r", "-z", commit).split(b"\0"):
        if not record:
            continue
        meta, raw = record.split(b"\t", 1)
        mode, kind, oid = meta.split()
        name = raw.decode()
        if source_path(name):
            require(mode in {b"100644", b"100755"} and kind == b"blob", f"不支持的源码条目 {name}")
            paths[name] = oid
    require(set(PACKAGE["FILES"]) <= paths.keys(), "提交缺少 Windows 打包文件。")
    for name, original in RENAMED.items():
        paths[name] = paths[original]
    return paths


def digest(value):
    return hashlib.sha256(value).hexdigest()


def compare_sources(paths, manifest, read):
    extra = {name for name in manifest if source_path(name)} - paths.keys() - RESTORED
    require(not extra, "包中含有未提交或已删除的程序文件。")
    require(paths.keys() <= manifest.keys(), "安装包缺少已提交的程序文件。")
    # Read Git objects directly, independent of checkout EOL conversion.
    data = io.BytesIO(git("cat-file", "--batch", data=b"".join(oid + b"\n" for oid in paths.values())))
    for name, oid in paths.items():
        obj, kind, size = data.readline().split()
        require(obj == oid and kind == b"blob", "Git 文件对象不完整。")
        value = data.read(int(size))
        require(len(value) == int(size) and data.read(1) == b"\n", "Git 文件内容不完整。")
        if name == PACKAGE["ACCOUNT_MODULE"]:
            value = PACKAGE["account_module"](value, read(PACKAGE["ACCOUNT_EXE"]))
        elif name == PACKAGE["ISOLATE_MODULE"]:
            value = PACKAGE["isolation_module"](value, read(PACKAGE["ISOLATE_EXE"]))
        elif name == PACKAGE["ACCOUNT_CLIENT"]:
            value = PACKAGE["account_client"](value)
        require(digest(value) == manifest[name], f"安装包与提交不同，文件为 {name}")


def checked_files(folder, root):
    info = folder.lstat()
    require(stat.S_ISDIR(info.st_mode) and not linked(info), "安装目录包含链接。")
    for entry in folder.iterdir():
        info = entry.lstat()
        require(not linked(info), "安装文件包含链接。")
        if stat.S_ISDIR(info.st_mode):
            yield from checked_files(entry, root)
        else:
            require(stat.S_ISREG(info.st_mode), "安装目录包含非常规文件。")
            yield entry.relative_to(root).as_posix()


def linked(info):
    return stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT


def compare_install(folder, manifest, manifest_hash):
    expected = {**manifest, "SHA256SUMS": manifest_hash}
    require(set(checked_files(folder, folder)) == expected.keys(), "安装目录与 ZIP 文件列表不一致。")
    def check(name):
        with (folder / name).open("rb") as handle:
            require(PACKAGE["digest_stream"](handle) == expected[name], f"本机文件不一致，文件为 {name}")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(check, expected))


def compare_report(report, version, manifest_hash, count):
    require(report.get("pass") is True and report.get("finished") and report.get("arch") == "x64"
            and report.get("version") == version and report.get("manifestSHA256") == manifest_hash
            and report.get("files") == count, "Windows 验收记录与当前安装包不匹配。")
    result = subprocess.run(["node", "-e", "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));"
                             "if(!require('./windows/validation/status.cjs').passed(r))process.exit(1)"],
                            cwd=ROOT, input=json.dumps(report).encode(), capture_output=True, timeout=30)
    require(result.returncode == 0, "Windows 验收记录有缺项或未通过项。")


def verify(archive, installed, report, offline):
    branch, commit = snapshot(offline)
    paths = tracked(commit)
    with contextlib.redirect_stdout(io.StringIO()):
        PACKAGE["verify"](archive)
    with ZipFile(archive) as package:
        raw = package.read("SHA256SUMS")
        manifest = {p: h for h, p in (line.split("  ", 1) for line in raw.decode().splitlines())}
        version = json.loads(package.read("package.json"))["version"]
        compare_sources(paths, manifest, package.read)
    compare_install(installed, manifest, digest(raw))
    if report:
        compare_report(json.loads(report.read_text(encoding="utf-8")), version, digest(raw), len(manifest))
    with archive.open("rb") as handle:
        checksum = PACKAGE["digest_stream"](handle)
    require(PACKAGE["sidecar"](archive).read_text(encoding="utf8").strip() == checksum + "  " + archive.name,
            "校验期间安装包发生变化。")
    require((branch, commit) == snapshot(offline), "校验期间分支或提交发生变化。")
    return dict(branch=branch, commit=commit, version=version, github="unchecked" if offline else "matched",
                sourceFiles=len(paths), installedFiles=len(manifest), archiveSHA256=checksum,
                manifestSHA256=digest(raw), acceptance="matched" if report else "unchecked")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--installed", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--offline", action="store_true", help="Skip upstream lookup and report GitHub as unchecked.")
    args = parser.parse_args()
    archive, installed = args.archive.absolute(), args.installed.absolute()
    report = args.report.absolute() if args.report else None
    os.chdir(ROOT)
    try:
        print(json.dumps(verify(archive, installed, report, args.offline), indent=2))
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    except (OSError, KeyError, BadZipFile, subprocess.SubprocessError):
        raise SystemExit("无法完成检查，请核对 Git、Node、安装目录、ZIP 与验收文件。") from None


if __name__ == "__main__":
    main()
