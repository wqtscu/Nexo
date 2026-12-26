"""Exercise the installed Nexo x64 runtime from a Windows console."""
import argparse
from importlib import metadata
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile


def check(scratch):
    if sys.platform != "win32" or platform.machine().lower() not in ("amd64", "x86_64") or sys.version_info[:2] != (3, 12):
        raise RuntimeError("Use the bundled Windows x64 interpreter")
    python = Path(sys.executable).resolve()
    root = python.parents[2]
    if not sys.flags.isolated or not sys.flags.utf8_mode:
        raise RuntimeError("Run the bundled interpreter with -I -X utf8 -B")
    os.environ.update(TMPDIR=str(scratch), TEMP=str(scratch), TMP=str(scratch), MPLBACKEND="Agg",
                      MPLCONFIGDIR=str(scratch), OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    inventory = json.loads(python.with_name("runtime-notices.json").read_text(encoding="utf-8"))
    if inventory[0]["version"] != platform.python_version():
        raise RuntimeError("Unexpected CPython build")
    for record in inventory[1:]:
        if metadata.version(record["name"]) != record["version"]:
            raise RuntimeError(record["name"] + " version mismatch")
    for module in ("numpy", "pandas", "pypdf", "NewareNDA", "xmltodict", "matplotlib", "scipy",
                   "PIL", "openpyxl", "skimage", "sklearn", "onnxruntime", "sentencepiece", "faiss", "h5py"):
        result = subprocess.run([sys.executable, "-I", "-X", "utf8", "-B", "-c",
                                 "from importlib import import_module;import_module(" + repr(module) + ")"],
                                timeout=90, capture_output=True, encoding="utf-8", cwd=scratch)
        if result.returncode:
            raise RuntimeError(module + " import failed: " + result.stderr[-1000:])
        print("OK", module)
    fixture = scratch / "中文 表格.csv"
    fixture.write_text("时间,信号\n0,1.25\n1,2.50\n", encoding="utf-8")
    payload = json.dumps({"action":"table_preview", "path":str(fixture), "limit":5}, ensure_ascii=False)
    result = subprocess.run([str(python), "-X", "utf8", "-B", "-u", str(root / "backend/worker.py")],
                            input=payload, capture_output=True, encoding="utf-8", cwd=root, timeout=90)
    if result.returncode or json.loads(result.stdout)["result"]["fields"] != ["时间", "信号"]:
        raise RuntimeError(result.stderr[-900:] or result.stdout[:900])
    print(f"OK {len(inventory)-1} distributions and Unicode worker I/O")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--scratch", type=Path, required=True)
    args = parser.parse_args()
    target = args.scratch.resolve()
    target.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix="Nexo 自检-", dir=target) as directory:
        check(Path(directory))
