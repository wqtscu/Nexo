"""Build runtime/speech from the pinned upstream files. Offline and idempotent."""
from pathlib import Path
from zipfile import ZipFile
from hashlib import sha256
import argparse, json

parser=argparse.ArgumentParser()
parser.add_argument("input",type=Path,help="Folder containing the five downloaded inputs (see SPEECH.md)")
parser.add_argument("output",type=Path,help="Staging directory, usually runtime/speech")
args=parser.parse_args()
base=args.input.resolve()
target=args.output.resolve()
manifest=json.loads(Path(__file__).with_name("speech-runtime.json").read_text("utf8"))
def source(name):
    file=base/name
    if file.is_symlink() or sha256(file.read_bytes()).hexdigest()!=manifest['inputs'][name]:
        raise ValueError("Invalid upstream artifact: "+name)
    return file

target.mkdir(parents=True,exist_ok=True)
if set(p.name for p in target.iterdir())-manifest['files'].keys():
    raise ValueError("Use an empty staging directory")
with ZipFile(source("engine-api.zip")) as engine:
    for name,digest in manifest['files'].items():
        if name=="zh-speech.rsp":
            content=Path(__file__).with_name(name).read_bytes()
        elif name.lower().endswith((".exe",".dll")):
            content=engine.read("Release/"+name)
        else:
            content=source("weights.bin" if name.startswith("ggml-base-") else name).read_bytes()
        if sha256(content).hexdigest()!=digest:
            raise ValueError("Unexpected speech file: "+name)
        out=target/name
        if out.is_symlink():
            raise ValueError("Linked target")
        if out.exists():
            if out.read_bytes()!=content:
                raise ValueError("Use a fresh directory for changed files")
        else:
            with out.open("xb") as stream:
                stream.write(content)
print("Verified",len(manifest['files']),"files for whisper.cpp",manifest["version"])
