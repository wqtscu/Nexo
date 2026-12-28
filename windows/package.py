"""Package the Nexo Windows source handoff and its checked offline runtime."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

NODE_VERSION = "24.24.0"
NODE_SHA256 = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e"
ISOLATE_EXE = "Nexo.Isolate.exe"
ISOLATE_MODULE = "app/runtime/windows-isolate.cjs"
ISOLATE_PIN = re.compile(rb"const isolationSHA256 = '(?:UNBOUND_NEXO_ISOLATE|[0-9a-f]{64})';")
MODULES = ("app", "backend", "shared", "resources", "workflows", "windows")
FILES = ('docs/RETRIEVAL-APACHE-LICENSE.txt', 'shared/tests/compact-request.test.cjs','shared/tests/table-compute.test.cjs','docs/FONT_LICENSE_DEJAVU.txt', 'docs/NOTO_FONT_LICENSE.txt', 'docs/ARIMO_FONT_LICENSE.txt', 'docs/THIRD_PARTY_NOTICES.txt', 'docs/RESEARCH_DATA_NOTICES.txt', 'docs/FONT_LICENSE_STIX.txt', 'docs/LEGACY_ENGINE_LICENSE.txt',
         "package.json", "requirements-verified.txt", "scripts/build-official-agents.cjs",
         "scripts/build-official-workflows.cjs", "scripts/build-windows-review.cjs", "scripts/windows-review.html.in",
         "shared/tests/research-progress.test.cjs", "shared/tests/research-space.test.cjs")
HANDOFF = {"AGENTS.md", "windows/CODEX.md", "windows/端侧功能对照.md",
           "windows/validation/reference/wide.png", "windows/validation/reference/compact.png",
           "scripts/build-windows-review.cjs", "scripts/windows-review.html.in",
           "shared/tests/research-progress.test.cjs", "shared/tests/research-space.test.cjs"}
MANDATORY = {
    'windows/validation/dots-cycle.cjs', 'windows/ui/research-space.js',
    'windows/validation/scientific-evidence.cjs', 'windows/ui/scientific-evidence.js',
    *(f"app/research/{name}.cjs" for name in ("knowledge-service", "knowledge-store", "dots",
                                            "progress-service", "research-progress", "chat-evidence")),
    'windows/speech.cjs',
    'windows/speech-runtime.json',
    'windows/provision-speech.py',
    'windows/zh-speech.rsp',
    'windows/SPEECH.md',
    'windows/library-source.cjs',
    'windows/audio.cjs',
    'windows/ui/comparison-source.js',
    'windows/ui/comparison-source.css',
    'windows/ui/notebook-audio.js',
    'windows/ui/voice.js',
    'windows/ui/voice.css',
    'windows/ui/voice-processor.js',
    'windows/ui/speech-review.js',
    'windows/validation/voice-cycle.cjs',
    'windows/validation/audio-cycle.cjs',
    'windows/validation/source-cycle.cjs',
    'windows/validation/library-cycle.cjs',
    'runtime/speech/whisper-cli.exe',
    'runtime/speech/ggml-base.dll',
    'runtime/speech/ggml-cpu.dll',
    'runtime/speech/ggml.dll',
    'runtime/speech/whisper.dll',
    'runtime/speech/ggml-base-q5_1.bin',
    'runtime/speech/LICENSE-whisper.cpp.txt',
    'runtime/speech/LICENSE-whisper.txt',
    'runtime/speech/jfk.wav',
    'runtime/speech/zh-speech.rsp',
    "app/agent/compact-request.cjs", "windows/validation/prompt-check.cjs", "windows/validation/prompt-cost.json",
    "shared/tests/compact-request.test.cjs", "shared/tests/table-compute.test.cjs",
    'windows/refinement.cjs',
    'windows/ui/figure-inspection.js',
    'windows/ui/figure-geometry.js',
    'windows/ui/note-format.js',
    'windows/ui/refinement.js',
    'windows/ui/refinement.css',
    'windows/ui/preferences.css',
    'windows/ui/preferences.js',
    'windows/validation/settings-cycle.cjs',
    'windows/validation/assembly-cycle.cjs',
    'windows/validation/richtext-cycle.cjs',
    'windows/validation/refinement-cycle.cjs',
    'resources/materials15/rietveld/pbso4.csv',
    'resources/materials15/rietveld/pbso4.metadata.json',
    'resources/materials15/rietveld/refinement/INST_XRY.PRM',
    'resources/materials15/rietveld/refinement/PbSO4-Wyckoff.cif',
    'resources/materials15/rietveld/LICENSE-GSAS-II-tutorials.txt',
    "windows/connector.cjs","windows/extensions.cjs","windows/ui/connector.js","windows/ui/connector.css",
    "windows/ui/translated-reader.js", "windows/ui/translation-layout.js", "windows/translated-pdf.cjs", "windows/python/translated_pdf.py",
    "windows/ui/workspace.js", "windows/ui/workspace-actions.js", "app/figures/windows-code-plot.cjs", "backend/windows_code_plot.py",
    "windows/ui/research-projects.js","windows/ui/market-details.js","windows/ui/particle.js","windows/ui/particle.css",
    "app/workflows/instance-labels.py",
    "windows/battery.cjs", "windows/ui/battery.js", "windows/ui/battery.css", "backend/battery_pack.py",
    "resources/toolpacks/battery/catalog.json", "windows/project-preview.cjs", "windows/ui/projects-preview.css",
    "windows/python/battery_groups.py","windows/validation/battery-selection.cjs", "windows/validation/battery-public.cjs",
    "resources/samples/binder_cv.csv","resources/samples/binder_gcd.csv","resources/samples/keysight_eis.csv",
    "resources/materials/opxrd_int_1.csv","resources/materials15/microscopy/stem_zro2.tif",
    "windows/validation/battery-cycle.cjs", "windows/capture.cjs", "windows/ocr/recognize.cjs", "windows/ocr/NOTICE.md", "windows/validation/ocr-sample.png",
    "windows/ui/notebook-capture.js", "windows/ui/notebook-capture.css", "windows/ui/notebook-folders.js",
    "windows/validation/status.cjs","windows/Check-Nexo.cmd","windows/ui/package.json",
    "windows/host/DesktopCommands.cs", "windows/validation/isolated-studio.cjs",
    "windows/host/WorkflowView.cs", "windows/workflow-app.cjs", "windows/validation/workflow-app.cjs",
    "windows/provision-gradio.py", "windows/gradio-runtime.json",
    "windows/ui/pdf-citations.js",
    *(f"windows/validation/{name}-cycle.cjs" for name in ("method","project","attachment","math","figure","evidence","market","particle","research","connector")),
    *(f"windows/ui/{f}" for f in ("locale.js","plot-memory.js","plot-memory.css","plot-gallery.js","records-library.js","figure-reference.js","workflow-preview.js",
        "desktop.js","projects.js","methods.js","attachments.js","attachments.css",
        "math.js","math-render.js","ocean/view.js","ocean/ocean.css","ocean/SOURCE.json","ocean/engine.js","ocean/LICENSE.txt")),
    "windows/validation/desktop-cycle.cjs", "windows/methods.json", "windows/protocol.cjs",
    *(f"windows/ui/{f}" for f in ("workflow-editor.js","workflow-graph.js","workflow.css","team.js",
        "figure-canvas.js","figure-composition.js","figure.js","figure.css","notebook.js","notebook.css",
        "app.js","style.css","shell.js","market.js","market.css","reply.js","reply.css","accounts.js",
        "literature.js","literature.css","author.js","mark.png")),
    "windows/features.cjs", "windows/ui/comparison.js", "windows/ui/workflow-chat.js", "windows/pdf.cjs", "windows/ui/reader.js", "windows/ui/reader.css", "windows/ui/library-tools.js",
    "windows/acceptance.cjs", "windows/validate-analysis.cjs", "windows/host/smoke.cjs", "windows/isolation/runtime.index",
    "Nexo.Account.exe", "Nexo.Isolate.exe", "README.md", "windows/isolation-smoke.cjs", "windows/smoke.cjs", "windows/README.md", "windows/HANDOFF.md",
    *FILES, "zxing.dll", "Nexo.exe", "Nexo.exe.config", "WebView2Loader.dll", "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll", "WebView2-LICENSE.txt", "WebView2-NOTICE.txt",
    "windows/server.cjs", "windows/ui/index.html", "windows/host/NodeSession.cs",
    "windows/host/Program.cs", "windows/host/build.ps1", "windows/package.py",
    "windows/python/runtime-lock.json", "windows/python/build.py", "windows/python/fetch.py",
    "shared/server.cjs", "app/runtime/windows-operators.json", "app/runtime/windows-operator.py",
    "app/runtime/windows-workflows.cjs", "app/runtime/windows-worker.cjs",
    ISOLATE_MODULE, "windows/isolation-smoke.cjs",
    "app/runtime/platform.cjs", "app/runtime/worker-client.cjs", "app/workflows/execute.cjs",
    "backend/worker.py", "resources/studies/index.json", "runtime/node/node.exe",
    "runtime/node/license.txt", "runtime/python/python.exe", "runtime/python/python312._pth",
    "runtime/python/python312.zip", "runtime/python/python312.dll", "runtime/python/LICENSE.txt",
    "runtime/python/runtime-notices.json", "runtime/python/Apache-2.0.txt",
    "runtime/python/Lib/site-packages/sklearn/.libs/vcomp140.dll",
    "runtime/python/Lib/site-packages/sklearn/.libs/msvcp140.dll",
    "windows/python/smoke.py", "windows/python/README.md", "windows/python/Apache-2.0.txt",
}
IGNORE_DIR = {"__pycache__", "__macosx", "node_modules", "coverage", "cache", "caches",
              "build", "dist", "out", "obj", "bin", "target", "tmp", "temp", "logs",
              "native-data", "workflow-data", "test-results", "test-data", "private"}
IGNORE_FILE = {"thumbs.db", "desktop.ini", "settings.json", "model-keys.json", "keys.json",
               "credentials.json", "secrets.json", "cookies.json", "tokens.json", "native.lock"}
IGNORE_EXT = (".pyc", ".pyo", ".tmp", ".log", ".bak", ".sqlite", ".sqlite3", ".db", ".db-wal",
              ".db-shm", ".pdb", ".pfx", ".key", ".pem", ".nupkg", ".user", ".suo", ".dmg")
WINDOWS_DEVICES = re.compile(r"^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.I)


def safe(name):
    for part in name.split("/"):
        if (not part or part in {".", ".."} or part.endswith((".", " ")) or WINDOWS_DEVICES.match(part)
                or re.search(r'[\\:*?"<>|\x00-\x1f]', part)):
            raise ValueError(f"Unsafe Windows archive path {name!r}")
    return name.casefold()


def tree(root, *, python=False):
    if root.is_symlink() or not root.is_dir():
        raise ValueError(f"Missing release directory {root}")
    for directory, subdirs, filenames in os.walk(root, followlinks=False, onerror=raise_io):
        directory = Path(directory)
        subdirs[:] = sorted(n for n in subdirs if (not n.startswith(".") or (python and n == ".libs"))
                            and n.casefold() not in IGNORE_DIR
                            and not (root.name == "shared" and n == "tests")
                            and not (directory / n).is_symlink())
        for name in sorted(filenames):
            file = directory / name
            low = name.casefold()
            if ((low.startswith(".") and not (python and low in {".lock", ".f2py_f2cmap"}))
                    or low.endswith(IGNORE_EXT) or low in IGNORE_FILE
                    or file.is_symlink() or not file.is_file()):
                continue
            yield file


def raise_io(error):
    raise error


def collect(root, build, native=None):
    files = {}
    unique = {"sha256sums"}

    def put(file, name):
        key = safe(name)
        if key in unique or file.is_symlink() or not file.is_file():
            raise ValueError(f"Missing, linked or colliding release file {name}")
        files[name] = file
        unique.add(key)

    for item in MODULES:
        for file in tree(root / item):
            put(file, file.relative_to(root).as_posix())
    for name in FILES:
        if (root / name).stat().st_size == 0:
            raise ValueError("Empty release file: " + name)
        put(root / name, name)
    if build is None:
        # Rebuild from a source handoff. An explicit host directory is a fresh
        # compilation. Never include the live settings or the entire parent tree.
        host = native if native is not None else root
        for name in ("zxing.dll", "Nexo.exe", "Nexo.Account.exe", "Nexo.Isolate.exe", "Nexo.exe.config",
                     "WebView2Loader.dll", "Microsoft.Web.WebView2.Core.dll",
                     "Microsoft.Web.WebView2.WinForms.dll", "WebView2-LICENSE.txt", "WebView2-NOTICE.txt"):
            put(host / name, name)
        python, node = root / 'runtime/python', root / 'runtime/node'
    else:
        host = build / "win-host/bin"
        for file in tree(host):
            put(file, file.relative_to(host).as_posix())
        python, node = build / "win-python/runtime/python", build / "win"
    for file in tree(python, python=True):
        put(file, "runtime/python/" + file.relative_to(python).as_posix())
    for name in ("node.exe","license.txt"):
        put(node / name, "runtime/node/" + name)
    for name in json.loads((root / "windows/speech-runtime.json").read_text("utf-8"))["files"]:
        put(root / "runtime/speech" / name, "runtime/speech/" + name)
    put(root / "windows/README.md", "README.md")
    put(root / "windows/CODEX.md", "AGENTS.md")
    return files


def canonical(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def isolation_module(module, binary):
    """Bind the release helper to this archive. Never discover helpers at runtime."""
    pin = "UNBOUND_NEXO_ISOLATE"
    if binary is not None:
        if not binary.startswith(b"MZ") or len(binary) > 64 * 1024 ** 2:
            raise ValueError("Invalid Windows isolation program")
        pin = hashlib.sha256(binary).hexdigest()
    result, count = ISOLATE_PIN.subn(f"const isolationSHA256 = '{pin}';".encode(), module)
    if count != 1:
        raise ValueError("Expected one Windows isolation release pin")
    return result


ACCOUNT_MODULE = 'app/runtime/windows-accounts.cjs'
ACCOUNT_EXE = 'Nexo.Account.exe'
ACCOUNT_CLIENT = 'app/models/chatgpt-account.cjs'


def account_client(code):
    """Windows builds use DPAPI even when staging a pre-Windows Mac client."""
    if b"windows-accounts.cjs" in code:
        return code
    entry = b"function protectedFile(file) {"
    if code.count(entry) != 1:
        raise ValueError("Check Windows account client integration")
    return code.replace(entry, entry + b"\n    if (process.platform === 'win32') return require('../runtime/windows-accounts.cjs').create(file);")

def account_module(code, binary):
    if not binary.startswith(b'MZ') or len(binary) > 1024**2:
        raise ValueError('Invalid account helper')
    expected = hashlib.sha256(binary).hexdigest()
    data, count = re.subn(rb"const pin='(?:__NEXO_ACCOUNT_SHA256__|[a-f0-9]{64})';",
                          f"const pin='{expected}';".encode(), code)
    if count != 1:
        raise ValueError('Windows account pin missing')
    return data


def integrity(names, read):
    for directory, name in [("katex","distribution.json"),("ocean","SOURCE.json")]:
        prefix=f"windows/ui/{directory}/"
        manifest=read(prefix+name)
        dist=json.loads(manifest)
        if directory=="katex":
            if hashlib.sha256(manifest).hexdigest()!="811c783fb553c2ecc9b265615809c000a0a08493a6d31117589cb869f9d55bc6":
                raise ValueError("Unexpected KaTeX asset manifest")
        elif (not {"engine.js","LICENSE.txt"}.issubset(dist["files"]) or
              hashlib.sha256(read("resources/ambient/ocean/ocean.js")).hexdigest()!=dist["sourceSha256"]):
            raise ValueError("Provider status engine and original source disagree")
        for key,digest in dist["files"].items():
            if prefix+key not in names or hashlib.sha256(read(prefix+key)).hexdigest()!=digest:
                raise ValueError(f"Invalid {directory} asset {key}")
    speech_manifest = read("windows/speech-runtime.json")
    if hashlib.sha256(speech_manifest).hexdigest() != "559226eb9038e7998ca298065985f2957a89019c912ff8c6c6a8eccc71077c23":
        raise ValueError("Unexpected speech manifest")
    for name, digest in json.loads(speech_manifest)["files"].items():
        data = read("runtime/speech/" + name)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("Speech runtime mismatch: " + name)
        if name.endswith((".dll", ".exe")):
            offset = int.from_bytes(data[60:64], "little")
            if data[:2] != b"MZ" or data[offset:offset+6] != bytes.fromhex("504500006486"):
                raise ValueError("Speech binary is not PE x64: " + name)
    battery_root = "resources/toolpacks/battery/"
    battery_manifest = read(battery_root+"manifest.json")
    if hashlib.sha256(battery_manifest).hexdigest() != "5ea383eb2be196b45e17f22e0a7aefc24ba2f9b171db8e33ba8d9ccf15f5cf39":
        raise ValueError("Battery vendor manifest mismatch")
    for key, digest in json.loads(battery_manifest)["files"].items():
        if battery_root+key not in names or hashlib.sha256(read(battery_root+key)).hexdigest() != digest:
            raise ValueError("Battery package mismatch: "+key)
    ocr_root = "windows/ocr/"
    ocr_manifest = read(ocr_root+"distribution.json")
    if hashlib.sha256(ocr_manifest).hexdigest() != "b99f481de78772ac14db6e9027569373a9d2afe0d7a0e1186209b8da263cb9c2":
        raise ValueError("OCR distribution manifest differs from the approved release")
    for key, digest in json.loads(ocr_manifest)["files"].items():
        if ocr_root+key not in names or hashlib.sha256(read(ocr_root+key)).hexdigest() != digest:
            raise ValueError("OCR asset mismatch: "+key)
    pdf_root = "windows/ui/pdfjs/"
    dist = json.loads(read(pdf_root + "distribution.json"))
    if dist["version"] != "6.5.438" or not {"pdf.js","pdf.worker.js","LICENSE"}.issubset(dist["files"]):
        raise ValueError("Incomplete PDF.js distribution")
    for key, digest in dist["files"].items():
        if pdf_root + key not in names or hashlib.sha256(read(pdf_root+key)).hexdigest() != digest:
            raise ValueError(f"Invalid PDF reader asset {key}")
    # Older, already shipped archives predate the Codex entry point.
    missing = MANDATORY.difference(names)
    if HANDOFF.intersection(names):
        missing.update(HANDOFF.difference(names))
        if not missing and (not read("AGENTS.md").strip() or read("AGENTS.md") != read("windows/CODEX.md")):
            raise ValueError("Inconsistent Windows developer instructions")
    if missing:
        raise ValueError(f"Missing files {sorted(missing)}")
    if hashlib.sha256(read("zxing.dll")).hexdigest() != "52f00a43f9574a411009899a6236f3efb5b597fbae0f3163dfec9cbb0c1f4d38":
        raise ValueError("Unexpected Windows sample label decoder")
    methods = set(json.loads(read("windows/methods.json")))
    if not {"researchSpace", "researchCreateChat", "chat", "chatSource", "sessionGet"} <= methods:
        raise ValueError("Incomplete Windows Dots bridge")
    version = json.loads(read("package.json"))["version"] + ".0"
    for name in ("Nexo.exe", ACCOUNT_EXE, ISOLATE_EXE):
        if (version + "\0").encode("utf-16-le") not in read(name):
            raise ValueError(f"Rebuild {name} for version {version}")
    if read(ACCOUNT_MODULE) != account_module(read(ACCOUNT_MODULE), read(ACCOUNT_EXE)):
        raise ValueError("Protected account helper does not match release")
    if b'windows-accounts.cjs' not in read('app/models/chatgpt-account.cjs'):
        raise ValueError('Windows account vault is not connected')
    module = read(ISOLATE_MODULE)
    if module != isolation_module(module, read(ISOLATE_EXE) if ISOLATE_EXE in names else None):
        raise ValueError("Isolation helper and release pin do not match")
    if hashlib.sha256(read("runtime/node/node.exe")).hexdigest() != NODE_SHA256:
        raise ValueError(f"Node.js v{NODE_VERSION} win-x64 hash mismatch")
    for name in ("Nexo.exe", "runtime/python/python.exe", "WebView2Loader.dll"):
        if read(name)[:2] != b"MZ":
            raise ValueError(name)
    startup = read("windows/host/NodeSession.cs").decode("utf-8-sig").replace(" ", "").lower()
    if '"runtime","python","scripts","python.exe"' in startup and '"runtime","python","python.exe"' not in startup:
        raise ValueError("Rebuild the host with the bundled runtime/python/python.exe path")
    catalog = sorted(n for n in names if n.startswith("resources/agent-catalog/") and n.endswith(".nexoagent"))
    studies = json.loads(read("resources/studies/index.json"))["items"]
    if len(catalog) != 15 or len(studies) != 11 or any(len(study["cases"]) != 5 for study in studies):
        raise ValueError("This release expects 15 agents and 11 studies of 5 cases each")
    for item in studies:
        file = f'resources/studies/{item["key"]}/data.csv'
        if hashlib.sha256(read(file)).hexdigest() != item["sha256"]:
            raise ValueError(f"Study digest mismatch: {file}")
    approved = json.loads(read("app/runtime/windows-operators.json"))
    pin = canonical(approved).encode()
    if any(pin not in read(f"app/runtime/{file}") for file in ("windows-operator.py", "windows-workflows.cjs")):
        raise ValueError("Release operator pins do not agree")
    used = set()
    for package in catalog:
        for workflow in json.loads(read(package))["workflow"]["workflows"]:
            for node in workflow["nodes"]:
                if "python" in node:
                    py = node["python"]
                    used.add(canonical({"source":py["source"], "requires":py.get("requires", [])}))
    if used != set(approved) or any(canonical(v) != k for k,v in approved.items()):
        raise ValueError("Agent code or dependency list does not match the reviewed operators")
    lock = json.loads(read("windows/python/runtime-lock.json"))
    inventory = json.loads(read("runtime/python/runtime-notices.json"))
    if [lock["interpreter"], *lock["wheels"]] != [{k:v for k,v in spec.items() if k != "notices"} for spec in inventory]:
        raise ValueError("Embedded Python and dependency lock do not match")
    for package in inventory:
        for notice in package["notices"]:
            if "runtime/python/" + notice not in names:
                raise ValueError(f"Missing license file: {notice}")


def digest_stream(stream):
    checksum = hashlib.sha256()
    while block := stream.read(1024 * 1024):
        checksum.update(block)
    return checksum.hexdigest()


def sidecar(file):
    return file.with_name(file.name + ".sha256")


def verify(file, external=True):
    if external:
        with file.open("rb") as handle:
            line = f"{digest_stream(handle)}  {file.name}"
        if sidecar(file).read_text(encoding="utf-8").strip() != line:
            raise ValueError("ZIP SHA-256 mismatch")
    with ZipFile(file) as archive:
        files = archive.infolist()
        names = {item.filename for item in files}
        if len({safe(n) for n in names}) != len(files) or any(stat.S_ISLNK(i.external_attr >> 16) for i in files):
            raise ValueError("Linked or duplicate archive entry")
        integrity(names, archive.read)
        names.remove("SHA256SUMS")
        checks = archive.read("SHA256SUMS").decode().splitlines()
        if len(checks) != len(names):
            raise ValueError("Incomplete checksum manifest")
        for name, line in zip(sorted(names), checks):
            with archive.open(name) as stream:
                if line != f"{digest_stream(stream)}  {name}":
                    raise ValueError(f"Content mismatch: {name}")
    print(f"Verified {len(names)} files, 15 agents, 55 scientific cases, Node.js v{NODE_VERSION}")


def package(root, build, out, native=None):
    files = collect(root, build, native)
    helper = files[ISOLATE_EXE].read_bytes() if ISOLATE_EXE in files else None
    bound = isolation_module(files[ISOLATE_MODULE].read_bytes(), helper)
    if helper is None:
        print("No isolation helper. Only the reviewed Windows operators will be available.")
    else:
        print("Windows isolation helper SHA-256", hashlib.sha256(helper).hexdigest())
    overrides = {
        ISOLATE_MODULE: bound,
        ACCOUNT_CLIENT: account_client(files[ACCOUNT_CLIENT].read_bytes()),
        ACCOUNT_MODULE: account_module(files[ACCOUNT_MODULE].read_bytes(), files[ACCOUNT_EXE].read_bytes()),
    }
    def payload(name):
        return overrides[name] if name in overrides else files[name].read_bytes()
    integrity(set(files), payload)
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.is_symlink() or sidecar(out).is_symlink():
        raise ValueError("Output paths may not be symlinks")
    with tempfile.TemporaryDirectory(dir=out.parent, prefix=".windows-pack-") as temp:
        target = Path(temp) / out.name
        with ZipFile(target, "w", compression=ZIP_DEFLATED, compresslevel=5, allowZip64=True) as archive:
            def add(name, data):
                # Fixed timestamps and attributes. Never transfer local owners or metadata.
                entry = ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = (stat.S_IFREG | 0o644) << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=5)
            checks = []
            for name, file in sorted(files.items()):
                data = payload(name)
                if not name.startswith("runtime/") and re.search(rb"/Users/(?!Shared/)[^/\s]{1,64}/(?:Desktop|Documents|Library|[.]codex)/", data):
                    raise ValueError(f"Remove embedded local paths from {name}")
                add(name, data)
                checks.append(f"{hashlib.sha256(data).hexdigest()}  {name}\n")
            add("SHA256SUMS", "".join(checks).encode())
        verify(target, external=False)
        with target.open("rb") as stream:
            checksum = digest_stream(stream)
        sidecar(target).write_text(f"{checksum}  {out.name}\n", encoding="utf-8", newline="\n")
        target.replace(out)
        sidecar(target).replace(sidecar(out))
        print(out, out.stat().st_size, checksum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for option in ("root", "build", "out", "verify","native"):
        parser.add_argument("--" + option, type=Path)
    args = parser.parse_args()
    if args.verify:
        verify(args.verify)
    elif args.root and args.out and args.out.suffix.lower() == ".zip":
        package(args.root, args.build, args.out, args.native)
    else:
        parser.error("provide --root SOURCE --build BUILD --out NAME.zip or --verify NAME.zip")
