#!/usr/bin/env python3
"""Install local checks, start isolated Nexo tasks and sync their exact upstream."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys

OWNER = "wqtscu"
BASE = "develop"
SLUG = r"[a-z0-9]+(?:-[a-z0-9]+)*"
LOGIN = r"[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?"
REMOTE = re.compile(r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)("
                    + LOGIN + r")/nexo(?:\.git)?", re.ASCII | re.I)
# Back up the old Nexo check. Never replace a custom hook.
OLD_CHECK = "c8d1c7dda6245caa3fa66aef3e81afd03368a1d4a02a77da5f965d3a28874b26"
HOOK = """#!/bin/sh
# Nexo team hook v1
set -eu
here=$(dirname "$0")
case "$(uname -s)" in
  MINGW*|MSYS*) if command -v py >/dev/null; then exec py -3 -I -B "$here/nexo-team.py" {command} "$@"; fi ;;
esac
if command -v python3 >/dev/null; then exec python3 -I -B "$here/nexo-team.py" {command} "$@"; fi
exec python -I -B "$here/nexo-team.py" {command} "$@"
"""


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def git(*args, optional=False):
    p = subprocess.run(["git", *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
    if p.returncode and optional:
        return ""
    require(not p.returncode, f"Git {args[0]} 未完成。请核对当前分支、权限和本地改动。")
    return p.stdout.rstrip("\n")


def setting(key):
    return git("config", "--local", "--get", key, optional=True)


def remote_owner(name):
    urls = [git("remote", "get-url", *mode, "--all", name) for mode in ((), ("--push",))]
    matches = [REMOTE.fullmatch(s) for s in urls]
    require(all(matches) and matches[0][1].lower() == matches[1][1].lower(),
            f"{name} 必须使用单一 GitHub Nexo 仓库，地址中不能携带凭据。")
    return matches[0][1].lower()


def routing(login, setup=False):
    require(re.fullmatch(LOGIN, login, re.ASCII), "请用 GitHub 登录名运行 setup。")
    owner = remote_owner("origin")
    require(owner in (OWNER, login), "origin 应指向本人的 Nexo Fork 或官方仓库。")
    pinned = setting("nexo.originOwner")
    require(not pinned or pinned == owner, "origin 的所有者已更换，请保留此副本并核对远端。")
    if owner == OWNER:
        return "origin"
    if setup and "upstream" not in git("remote").splitlines():
        scheme = "https://github.com/" if git("remote", "get-url", "origin").startswith("https:") else "git@github.com:"
        git("remote", "add", "upstream", scheme + OWNER + "/Nexo.git")
    require(remote_owner("upstream") == OWNER, "upstream 必须指向官方仓库。")
    return "upstream"


def install(login):
    require(not git("config", "--get", "core.hooksPath", optional=True),
            "已有自定义 core.hooksPath，保留原配置，请先检查钩子共存方式。")
    old = setting("nexo.login")
    require(not old or old == login, "此副本已有其他开发者配置，请使用独立克隆。")
    hooks = Path(git("rev-parse", "--git-path", "hooks"))
    require(not hooks.is_symlink(), "不写入链接的 hooks 目录。")
    here = Path(__file__).resolve()
    files = {"nexo-team.py": here.read_bytes(), "nexo-guard.py": here.with_name("repository_guard.py").read_bytes()}
    for name in ("pre-commit", "pre-push"):
        files[name] = HOOK.format(command=name).encode()
    backup = None
    for name, data in files.items():
        path = hooks / name
        require(not path.is_symlink(), f"拒绝替换链接 {name}")
        if not path.exists():
            continue
        prior = path.read_bytes()
        if prior == data:
            continue
        if name == "pre-commit" and hashlib.sha256(prior).hexdigest() == OLD_CHECK:
            backup = prior
        else:
            require(name.startswith("nexo-") and hashlib.sha256(prior).hexdigest() == setting("nexo." + name[:-3]),
                    f"保留已有的 {name}，未安装。请先核对自定义钩子。")
    official = routing(login, setup=True)
    hooks.mkdir(parents=True, exist_ok=True)
    if backup:
        with (hooks / "pre-commit.before-nexo-team").open("xb") as f:
            f.write(backup)
    for name, data in files.items():
        path = hooks / name
        if not path.exists() or path.read_bytes() != data:
            with path.with_name(name + ".new").open("xb") as f:
                f.write(data)
            os.chmod(f.name, 0o700)
            os.replace(f.name, path)
        if name.startswith("nexo-"):
            git("config", "--local", "nexo." + name[:-3], hashlib.sha256(data).hexdigest())
        else:
            path.chmod(0o700)
    git("config", "--local", "nexo.originOwner", remote_owner("origin"))
    for key, value in [("nexo.login", login), ("push.default", "simple"), ("pull.ff", "only"),
                       ("remote.pushDefault", "origin"), ("fetch.prune", "true")]:
        git("config", "--local", key, value)
    print(f"Ready: {official}/{BASE} → codex/{login}/<task> → origin")


def task_branch(login):
    name = git("symbolic-ref", "--short", "HEAD")
    valid = re.fullmatch(f"codex/{login}/{SLUG}", name)
    # The original owner may continue the existing, published research branch.
    legacy = login == OWNER and name == "codex/scientific-evidence"
    require(valid or legacy, "请在本人 codex/<登录名>/<任务> 分支操作，禁止直推集成分支。")
    return name


def guard(*args):
    # Use trusted local snapshots, never load code from an incoming PR.
    code = subprocess.call([sys.executable, "-I", "-B", str(Path(__file__).with_name("nexo-guard.py")), *args])
    require(code == 0, "提交内容未通过仓库检查。")


def pre_push(login, official, remote, location):
    require(remote == "origin" and location == git("remote", "get-url", "--push", "origin"),
            "拒绝向非指定远端推送。")
    ref = "refs/heads/" + task_branch(login)
    head = git("rev-parse", "HEAD")
    anchor = f"refs/remotes/{official}/{BASE}"
    git("merge-base", anchor, head)
    for line in sys.stdin:
        fields = line.split()
        require(len(fields) == 4, "无效的推送请求。")
        source, new, target, old = fields
        require(source in (ref, "HEAD") and target == ref and new == head,
                "只允许当前提交到同名分支，禁止删除、标签或跨分支写入。")
        exclude = ["^" + anchor]
        if old != "0" * 40:
            require(re.fullmatch("[0-9a-f]{40}", old), "无效的远端版本。")
            git("merge-base", "--is-ancestor", old, new)
            exclude.append("^" + old)
        # A clean tip can still expose a secret in the history being pushed.
        for commit in git("rev-list", head, *exclude).splitlines() or [head]:
            guard("--revision", commit)


def clean():
    require(not git("status", "--porcelain"), "本地仍有改动或未跟踪文件，请保留现场并使用独立工作树。")


def begin(args, login, official):
    require(re.fullmatch(SLUG, args.task) and len(args.task) <= 80, "任务名请用小写英文、数字和短横线。")
    branch = f"codex/{login}/{args.task}"
    if not args.worktree:
        clean()
    for name in dict.fromkeys([official, "origin"]):
        git("fetch", "--prune", name)
    remote = f"refs/remotes/{official}/{BASE}"
    sha = git("rev-parse", "--verify", remote + "^{commit}")
    for prefix in ("heads", "remotes/origin"):
        require(not git("rev-parse", "--verify", f"refs/{prefix}/{branch}", optional=True),
                "同名任务已存在，请换任务名或在原分支运行 sync。")
    if args.worktree:
        target = Path(args.worktree).absolute()
        require(not target.exists() and not target.is_symlink(), "工作树路径必须是新目录。")
        git("worktree", "add", "--no-track", "-b", branch, str(target), sha)
    else:
        git("checkout", "--no-overwrite-ignore", "--no-track", "-b", branch, sha)
    print(branch, sha)


def sync(login, official):
    clean()
    branch = task_branch(login)
    expected = "refs/remotes/origin/" + branch
    require(git("rev-parse", "--symbolic-full-name", "@{upstream}") == expected, "任务上游必须是 origin 的同名分支。")
    for name in dict.fromkeys([official, "origin"]):
        git("fetch", "--prune", name)
    git("merge", "--ff-only", "--no-overwrite-ignore", expected)
    print(branch, git("rev-parse", "HEAD"))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    subs = p.add_subparsers(dest="mode", required=True)
    subs.add_parser("setup").add_argument("login", type=str.lower)
    start = subs.add_parser("start")
    start.add_argument("task")
    start.add_argument("--worktree")
    subs.add_parser("sync")
    subs.add_parser("pre-commit")
    push = subs.add_parser("pre-push")
    push.add_argument("remote")
    push.add_argument("location")
    args = p.parse_args()
    require(not git("rev-parse", "--show-prefix"), "请从项目根目录运行。")
    if args.mode == "setup":
        return install(args.login)
    login = setting("nexo.login")
    official = routing(login)
    if args.mode == "pre-commit":
        task_branch(login)
        guard()
    elif args.mode == "pre-push":
        pre_push(login, official, args.remote, args.location)
    elif args.mode == "start":
        begin(args, login, official)
    else:
        sync(login, official)


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError):
        sys.exit("无法读取或写入本地 Git 配置或钩子。请检查路径与权限。")
