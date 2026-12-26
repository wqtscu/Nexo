"""Run one release-pinned operator. No caller-supplied code, paths or imports."""
import contextlib
import hashlib
from importlib.metadata import PackageNotFoundError, version
import json
from pathlib import Path
import sys


RELEASE = "f1609e50997b4e544642ef14c01705fb4104d91261f84b5b7ce07d1242127ac7"


def digest(value):
    canonical = json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def compute(request):
    if not isinstance(request, dict) or set(request) != {"operator", "inputs"}:
        raise ValueError("无效的内置计算请求")
    manifest = Path(__file__).with_name("windows-operators.json")
    if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size > 512 * 1024:
        raise ValueError("Windows 内置计算清单无效")
    entries = json.loads(manifest.read_text(encoding="utf-8"))
    if digest(entries) != RELEASE:
        raise ValueError("Windows 内置计算清单与发布版本不一致")
    operator = entries.get(request["operator"])
    if not operator or digest(operator) != request["operator"]:
        raise ValueError("此计算节点未通过审核，未执行")
    for requirement in operator["requires"]:
        package, expected = requirement.split("==")
        try:
            installed = version(package)
        except PackageNotFoundError:
            installed = None
        if installed != expected:
            raise ValueError(f'内置计算需要 {requirement}，当前版本为 {installed or "未安装"}')
    # Source is taken exclusively from the integrity-checked release, never stdin.
    scope = {"__name__": "workflow_step"}
    with contextlib.redirect_stdout(sys.stderr):
        exec(compile(operator["source"], "release_operator.py", "exec"), scope)
        return scope["run"](request["inputs"])


if __name__ == "__main__":
    try:
        result = compute(json.load(sys.stdin))
        print(json.dumps({"ok": True, "result": result}, allow_nan=False))
    except Exception as error:
        print(json.dumps({"ok": False, "error": f"{type(error).__name__}: {error}"[:1200]}))
        sys.exit(1)
