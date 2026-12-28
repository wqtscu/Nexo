"""Prepare the optional Windows Gradio UI from verified local release files."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile


def checked(directory, entries):
    files = []
    for name, digest in entries.items():
        path = directory / name
        if (name != path.name or path.is_symlink() or not path.is_file()
                or sha256(path.read_bytes()).hexdigest() != digest):
            raise ValueError("Missing or changed dependency: " + name)
        files.append(path)
    return files


def provision(source, target):
    if os.name != "nt":
        raise ValueError("Use Windows x64")
    if target.exists() or target.is_symlink():
        raise ValueError("Choose a new, unused directory")
    lock = json.loads(Path(__file__).with_name("gradio-runtime.json").read_text("utf-8"))
    python, = checked(source, lock["python"])
    wheels = checked(source / "wheels", lock["wheels"])
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix="nexo-ui-") as scratch:
        root = Path(scratch)
        with ZipFile(python) as archive:
            archive.extractall(root, [p for p in archive.namelist() if p.startswith("tools/")])
        tools = root / "tools"
        command = [str(tools / "python.exe"), "-I", "-B", "-X", "utf8"]
        env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "COMSPEC") if k in os.environ}
        env.update(TEMP=scratch, TMP=scratch, USERPROFILE=scratch, PIP_CONFIG_FILE=os.devnull,
                   PATH=str(tools) + os.pathsep + str(Path(env["SystemRoot"]) / "System32"),
                   GRADIO_ANALYTICS_ENABLED="False", HF_HUB_OFFLINE="1", OPENBLAS_NUM_THREADS="1")

        def run(*args):
            subprocess.run([*command, *args], cwd=root, check=True, env=env, timeout=360,
                           creationflags=subprocess.CREATE_NO_WINDOW)

        run("-m", "ensurepip", "--default-pip")
        run("-m", "pip", "--isolated", "install", "--disable-pip-version-check", "--no-index",
            "--no-cache-dir", "--no-compile", "--no-warn-script-location", "-q", *map(str, wheels))
        run("-m", "pip", "--isolated", "check")
        run("-c", "import gradio, sys; assert sys.version_info[:3] == (3, 11, 8) and gradio.__version__ == '6.8.0'")
        tools.rename(target)
    print("Ready: CPython 3.11.8, Gradio 6.8.0,", len(wheels), "verified wheels")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="NuGet package and wheels/ directory")
    parser.add_argument("--output", type=Path,
                        default=Path(os.environ["LOCALAPPDATA"]) / "Nexo" / "runtimes" / "gradio-6.8.0")
    opts = parser.parse_args()
    provision(opts.input.resolve(), opts.output.absolute())
