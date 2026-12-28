#!/usr/bin/env python3
"""Run one reviewed Git snapshot per device. Export only bounded, comparable status fields."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
LANES = {
    "cloud": ("guard", "snapshot", "contracts", "node", "syntax"),
    "mac": ("guard", "snapshot", "runtime", "shared", "dots", "research", "swift-notebook", "swift-chat"),
    "windows": ("guard", "snapshot", "base", "host", "package", "acceptance"),
}
BASE = "fa669b3a0948520a23b0e116fd7f87d4d408f9e823b8534d3cd964fa1bb53c7d"
SUITES = ("shared/tests/research-progress.test.cjs", "shared/tests/compact-request.test.cjs",
          "shared/tests/table-compute.test.cjs", "tests/dot-model-check.test.cjs",
          "tests/security-boundaries.test.cjs", "tests/desktop-parity.test.cjs",
          "shared/tests/windows-translation.test.cjs", "shared/tests/windows-gradio.test.cjs",
          "shared/tests/windows-notes.test.cjs", "shared/tests/windows-connections.test.cjs")
SYSTEMS = {"cloud": ("Linux", "Darwin", "Windows"), "mac": ("Darwin",), "windows": ("Windows",)}


class Blocked(Exception):
    pass


def digest(file):
    h = sha256()
    with file.open("rb") as f:
        for data in iter(lambda: f.read(1024 * 1024), b""):
            h.update(data)
    return h.hexdigest()


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode().strip()


def environment():
    # Child tests have no reason to see repository credentials, cloud secrets or account settings.
    keep = ("PATH", "LANG", "SYSTEMROOT", "WINDIR", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA",
            "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
            "OS", "LOCALAPPDATA", "USERPROFILE", "APPDATA", "TEMP", "TMP")
    return {**{k: os.environ[k] for k in keep if k in os.environ},
            "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1", "PYTHONUTF8": "1",
            "GIT_TERMINAL_PROMPT": "0", "NEXO_STORE_BUILD": "0", "CI": "1"}


def run(directory, env, *cmd, timeout=360):
    result = subprocess.run(cmd, cwd=directory, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
    if result.returncode:
        # Logs may include raw inputs or full user paths. Never return them to the coordinator.
        raise subprocess.CalledProcessError(result.returncode, cmd[0])
    return result.stdout


def runtime_mac(work, env):
    if platform.machine() != "arm64":
        raise Blocked("Mac QA needs the local arm64 runtime")
    runtime = Path(os.environ.get("NEXO_MAC_RUNTIME", ROOT / "runtime/darwin-arm64")).resolve()
    node, python = runtime / "node/bin/node", runtime / "python/bin/python3"
    if not all(p.is_file() for p in (node, python)):
        raise Blocked("Set NEXO_MAC_RUNTIME to the local darwin-arm64 directory")
    (work / "runtime").mkdir()
    (work / "runtime/darwin-arm64").symlink_to(runtime, target_is_directory=True)
    (work / "work").mkdir()
    (work / "work/.venv").symlink_to(runtime / "python", target_is_directory=True)
    env.update(VOLTF_PYTHON=str(python), NEXO_WORKFLOW_PYTHON=str(python), VOLTF_NODE=str(node))
    return node


def windows_studies(work, archive, manifest):
    # The public tree omits these datasets and the packages that embed them.
    # Rebuild with this revision's recipes and pinned hashes, never old agent code.
    with tempfile.TemporaryDirectory(dir=work.parent, prefix="studies-") as tmp:
        args = []
        for key in ("astronomy", "climatology", "geophysics"):
            name = f"resources/studies/{key}/data.csv"
            data = archive.read(name)
            if sha256(data).hexdigest() != manifest.get(name):
                raise Blocked("Windows study dependency mismatch")
            source = Path(tmp) / f"{key}.csv"
            source.write_bytes(data)
            args.extend([f"--{key}", str(source.resolve())])
        run(work, environment(), sys.executable, "-I", "-B", "scripts/restore-studies.py", *args)


def windows_base(work, base):
    # The application and all its tests must come from the Git snapshot.
    if not base or not base.is_file() or digest(base) != BASE:
        raise Blocked("Set NEXO_WINDOWS_BASE to the reviewed 0.63.6 development ZIP")
    with ZipFile(base) as archive:
        manifest = {p: h for h, p in (row.split("  ", 1) for row in archive.read("SHA256SUMS").decode().splitlines())}
        native = {p for p in manifest if p.startswith(("windows/host/", "windows/isolation/"))}
        current = {file.relative_to(work).as_posix() for name in ("host", "isolation")
                   for file in (work / "windows" / name).rglob("*") if file.is_file()}
        same = (native == current and all(digest(work / p) == manifest[p] for p in current)
                and json.loads(archive.read("package.json"))["version"] == json.loads((work / "package.json").read_text("utf8"))["version"])
        windows_studies(work, archive, manifest)
        for name in manifest:
            if name.startswith("runtime/") or (same and "/" not in name and name not in {"AGENTS.md", "README.md", "package.json", "requirements-verified.txt"}):
                archive.extract(name, work)
                if digest(work / name) != manifest[name]:
                    raise Blocked("Windows dependency mismatch")
        return same


def windows_host(work, env, same):
    if same:
        return []
    sdk = os.environ.get("NEXO_WEBVIEW2_SDK")
    if not sdk or not Path(sdk).is_file():
        raise Blocked("Native code changed. Supply the pinned SDK package via NEXO_WEBVIEW2_SDK")
    labels = os.environ.get("NEXO_ZXING_SDK")
    if not labels or not Path(labels).is_file():
        raise Blocked("Supply the pinned label reader package via NEXO_ZXING_SDK")
    # PowerShell 7's module path can shadow the inbox Windows PowerShell modules.
    pshome = Path(env["SYSTEMROOT"]) / "System32/WindowsPowerShell/v1.0"
    build_env = {**env, "PSMODULEPATH": str(pshome / "Modules")}
    for script, opts in (("host/build", ["-SdkPackage", str(Path(sdk).resolve()),
                                         "-LabelPackage", str(Path(labels).resolve()), "-Test"]),
                         ("host/build-account", ["-Test"]), ("isolation/build", [])):
        run(work, build_env, pshome / "powershell.exe", "-NoProfile", "-NonInteractive", "-File",
            "windows/" + script + ".ps1", *opts)
    return ["--native", "build/windows-host/bin"]


def windows_package(work, env, native):
    target = work.parent / "test.zip"
    python = work / "runtime/python/python.exe"
    run(work, env, python, "-I", "-B", "windows/package.py", "--root", ".", *native, "--out", target, timeout=900)
    run(work, env, python, "-I", "-B", "windows/package.py", "--verify", target, timeout=900)
    with ZipFile(target) as artifact:
        path = work.parent / "app"
        artifact.extractall(path)
    return path


def windows_acceptance(app, env):
    node = app / "runtime/node/node.exe"
    output = run(app, env, node, "windows/acceptance.cjs", timeout=14400)
    # Use only the directory emitted by this process, never a previous passing report.
    first = output.decode("utf8").splitlines()[0]
    directory = Path(first.removeprefix("QA directory ")).resolve()
    if directory.parent != (Path(env["LOCALAPPDATA"]) / "Nexo/qa").resolve() or not directory.name.startswith("acceptance-"):
        raise Blocked("No matching native QA folder")
    report = json.loads((directory / "report.json").read_text("utf8"))
    if not (report.get("pass") is True and report.get("finished") and report["arch"] == "x64"
            and report["version"] == json.loads((app / "package.json").read_text("utf8"))["version"]
            and report["manifestSHA256"] == digest(app / "SHA256SUMS")):
        raise Blocked("Native report does not match the package")
    run(app, env, node, "-e", "const r=require('fs').readFileSync(process.argv[1],'utf8');"
        "if(!require('./windows/validation/status.cjs').passed(JSON.parse(r))) process.exit(1)", str(directory / "report.json"))
    return report["manifestSHA256"]


def expected(lane, real):
    if lane not in LANES or type(real) is not bool or real and lane != "mac":
        raise ValueError("invalid lane or data mode")
    return LANES[lane] + (("real-data",) if real else ())


def validate(report, commit, lane):
    keys = {"schema", "commit", "system", "lane", "real", "passed", "status", "elapsed", "utc", "package"}
    if not isinstance(report, dict) or set(report) != keys or type(report["schema"]) is not int or report["schema"] != 1 or report["lane"] != lane or report["commit"] != commit:
        raise ValueError("invalid or mismatched receipt")
    names = expected(lane, report["real"])
    completed = report["passed"]
    if (report["system"] not in SYSTEMS[lane] or report["status"] not in ("passed", "failed", "blocked")
            or type(report["elapsed"]) is not int or not 0 <= report["elapsed"] <= 86400
            or not isinstance(report["utc"], str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", report["utc"])
            or type(completed) is not list or len(completed) > len(names) or completed != list(names[:len(completed)])
            or (report["status"] == "passed") != (len(completed) == len(names))):
        raise ValueError("inconsistent receipt")
    if lane == "windows" and report["status"] == "passed":
        if not isinstance(report["package"], str) or not re.fullmatch("[0-9a-f]{64}", report["package"]):
            raise ValueError("missing Windows package fingerprint")
    elif report["package"] is not None:
        raise ValueError("unexpected package field")
    return report["status"]


def summarize(commit, paths, require_real=False):
    states = dict.fromkeys(LANES, "pending")
    for path in paths:
        if path.stat().st_size > 4096:
            raise ValueError("oversized receipt")
        report = json.loads(path.read_text("utf8"))
        lane = report["lane"]
        if lane not in states or states[lane] != "pending":
            raise ValueError("unknown or duplicate lane")
        states[lane] = validate(report, commit, lane)
        if lane == "cloud" and report["system"] != "Linux" and states[lane] == "passed":
            states[lane] = "local rehearsal"
        if lane == "mac" and require_real and not report["real"] and states[lane] == "passed":
            states[lane] = "real-data pending"
    print(commit, json.dumps(states), "Manual UI review is separate.")
    return 0 if all(value == "passed" for value in states.values()) else 1


def execute(lane, commit, real):
    if platform.system() not in SYSTEMS[lane]:
        raise Blocked("Run this lane on its target OS")
    names = expected(lane, real)
    home = ROOT / "build" / "dot" / commit
    if home.resolve() != home:
        raise Blocked("Unsafe output location")
    home.mkdir(parents=True, exist_ok=True)
    path = home / (lane + ".json")
    started = time.monotonic()
    report = dict(schema=1, lane=lane, system=platform.system(), commit=commit, real=real, passed=[],
                  status="blocked", elapsed=0, utc=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), package=None)

    def save():
        report["elapsed"] = round(time.monotonic() - started)
        with tempfile.NamedTemporaryFile(mode="w", dir=home, delete=False) as f:
            json.dump(report, f)
        Path(f.name).replace(path)

    def step(name, function, *args, **kwargs):
        if name != names[len(report["passed"])]:
            raise RuntimeError("unexpected stage order")
        print(lane, name, flush=True)
        result = function(*args, **kwargs)
        report["passed"].append(name)
        return result

    save()
    try:
        env = environment()
        step("guard", run, ROOT, env, sys.executable, "-B", "scripts/repository_guard.py", "--revision", commit)
        with tempfile.TemporaryDirectory(dir=home.parent, prefix="qa-") as tmp:
            work = Path(tmp) / "src"

            def snapshot():
                archive = Path(tmp) / "source.zip"
                git("archive", "--format=zip", "--output", str(archive), commit)
                with ZipFile(archive) as files:
                    files.extractall(work)
                archive.unlink()

            step("snapshot", snapshot)
            for name in ("HOME", "TMPDIR", "XDG_CACHE_HOME", "MPLCONFIGDIR"):
                sub = Path(tmp) / name
                sub.mkdir()
                env[name] = str(sub)
            if lane == "cloud":
                node = shutil.which("node")
                if not node:
                    raise Blocked("Need Node 24")
                step("contracts", run, work, env, sys.executable, "-B", "tests/test_dot_flow.py")
                step("node", run, work, env, node, "--test", *SUITES)
                step("syntax", run, work, env, node, "-e",
                     "const cp=require('node:child_process');for (const f of process.argv.slice(1))"
                     "cp.execFileSync(process.execPath,['--check', f])",
                     "windows/ui/research-space.js", "windows/ui/app.js", "windows/protocol.cjs", "windows/server.cjs")
            elif lane == "mac":
                node = step("runtime", runtime_mac, work, env)
                step("shared", run, work, env, node, "--test", *SUITES, "shared/tests/research-space.test.cjs",
                     "shared/tests/temporary-credential.test.cjs", "shared/tests/commercial-access.test.cjs")
                for task in ("dots", "research"):
                    step(task, run, work, env, node, "windows/validation/" + task + "-cycle.cjs")
                for task, script in (("swift-notebook", "notebook-refresh"), ("swift-chat", "chat-presentation")):
                    step(task, run, work, env, "/bin/zsh", "macOS/test-" + script + ".sh", timeout=900)
                if real:
                    folder = Path(os.environ.get("NEXO_TEST_DATA", ROOT / "test-data"))
                    if not folder.is_dir():
                        raise Blocked("No local test data available")
                    step("real-data", run, work, dict(env, NEXO_TEST_DATA=str(folder.resolve())), node, "scripts/test-data.cjs", timeout=1200)
            else:
                path_arg = os.environ.get("NEXO_WINDOWS_BASE")
                same = step("base", windows_base, work, Path(path_arg) if path_arg else None)
                native = step("host", windows_host, work, env, same)
                app = step("package", windows_package, work, env, native)
                report["package"] = step("acceptance", windows_acceptance, app, env)
        report["status"] = "passed"
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        report["status"] = "failed"
        print("Stage failed", getattr(exc, "returncode", "timeout"), "Inspect on this device. No raw logs exported.")
    except (Blocked, OSError) as exc:
        print(str(exc) if isinstance(exc, Blocked) else "Check local requirements")
    finally:
        save()
    print(report["status"], path.relative_to(ROOT))
    return 0 if report["status"] == "passed" else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("lane", choices=[*LANES, "summary"])
    ap.add_argument("--commit", required=True, help="full reviewed Git SHA, identical on each device")
    ap.add_argument("--real-data", action="store_true", help="Mac only, explicitly include local source readback")
    ap.add_argument("receipts", type=Path, nargs="*")
    args = ap.parse_intermixed_args()
    if not re.fullmatch("[0-9a-f]{40}", args.commit) or args.commit != git("rev-parse", "HEAD"):
        raise Blocked("Checkout does not match requested commit")
    if args.lane == "summary":
        return summarize(args.commit, args.receipts, args.real_data)
    if args.receipts or args.real_data and args.lane != "mac":
        ap.error("receipts are for summary only, real-data is for mac or summary")
    if git("status", "--porcelain", "--untracked-files=no"):
        raise Blocked("Tracked files changed. Keep this checkout and use a clean worktree.")
    return execute(args.lane, args.commit, args.real_data)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Blocked, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError, EOFError, BadZipFile) as exc:
        sys.exit(str(exc) if isinstance(exc, Blocked) else "Invalid receipt, archive or local Git setup.")
