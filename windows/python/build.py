"""Assemble an offline, application-local Windows x64 Python. No package code is run."""
import argparse
from email.parser import BytesParser
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
import stat
import struct
import tempfile
from zipfile import ZipFile

from fetch import LOCK, ROOT, fetch


SITE = PurePosixPath("Lib/site-packages")
PYTHON_PATH = "python312.zip\n.\nLib/site-packages\n../../backend\n"
APACHE_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"


def normalize(name):
    return re.sub(r"[-_.]+", "-", name.lower())


def check_lock():
    versions = {wheel["name"]: wheel["version"] for wheel in LOCK["wheels"]}
    requirements = (ROOT / "requirements-verified.txt").read_text(encoding="utf-8")
    pinned = {normalize(k): v for k, v in (line.split("==") for line in requirements.splitlines() if "==" in line)}
    if pinned != {name: ver for name, ver in versions.items() if name != "tzdata"} or "tzdata" not in versions:
        raise ValueError("Refresh the Windows lock after reviewing changes to requirements-verified.txt")
    for wheel in LOCK["wheels"]:
        for req in wheel["requires"]:
            if re.split(r"[<=>!~]", req)[0] not in versions:
                raise ValueError(f"Missing Windows dependency {req}")
        if not wheel["filename"].endswith(("-win_amd64.whl", "-none-any.whl")):
            raise ValueError(wheel["filename"])


def target(member, wheel):
    parts = member.filename.split("/")
    if (any(p in ("", ".", "..") or p.endswith((" ", ".")) or ":" in p or "\\" in p for p in parts)
            or stat.S_ISLNK(member.external_attr >> 16)):
        raise ValueError(f"Invalid archive path: {member.filename}")
    if not wheel:
        return PurePosixPath(*parts)
    if parts[0].endswith(".data"):
        base = {"purelib":SITE, "platlib":SITE, "data":PurePosixPath("."), "scripts":PurePosixPath("Scripts"),
                "headers":PurePosixPath("include")}[parts[1]]
        return base.joinpath(*parts[2:])
    return SITE.joinpath(*parts)


def check_binary(data, name):
    if name.suffix.lower() not in {".pyd", ".dll", ".exe"}:
        return False
    if data[:2] != b"MZ":
        raise ValueError(f"Missing DOS header: {name}")
    pointer = struct.unpack_from("<I", data, 60)[0]
    if data[pointer:pointer+6] != b"PE\0\0\x64\x86":
        raise ValueError(f"Expected a Windows x64 PE file: {name}")
    return True


def assemble(out, cache):
    names = set()
    inventory = []
    binary_count = 0
    for package in [LOCK["interpreter"], *LOCK["wheels"]]:
        wheel = package is not LOCK["interpreter"]
        licenses = []
        with ZipFile(cache / package["filename"]) as archive:
            if wheel:
                meta, = [name for name in archive.namelist() if name.count("/") == 1 and name.endswith(".dist-info/METADATA")]
                message = BytesParser().parsebytes(archive.read(meta))
                if normalize(message["Name"]) != package["name"] or message["Version"] != package["version"]:
                    raise ValueError(f"Distribution mismatch: {meta}")
            for entry in archive.infolist():
                if entry.is_dir():
                    continue
                # These setuptools data files are templates for generating launchers
                # on other architectures. The runtime never builds packages.
                if package["name"] == "setuptools" and re.fullmatch(
                        r"setuptools/(?:cli|gui)(?:-32|-arm64)?[.]exe", entry.filename):
                    continue
                relative = target(entry, wheel)
                key = relative.as_posix().casefold()
                if key in names:
                    raise ValueError(f"Case-insensitive collision: {relative}")
                names.add(key)
                data = archive.read(entry)
                binary_count += int(check_binary(data, relative))
                destination = out / relative
                destination.parent.mkdir(exist_ok=True, parents=True)
                destination.write_bytes(data)
                if re.search("licen[cs]e|copying|notice", relative.name, flags=re.I):
                    licenses.append(relative.as_posix())
        if package["name"] in ("sentencepiece", "flatbuffers"):
            licenses.append("Apache-2.0.txt")
        if not licenses:
            raise ValueError(f"Missing notices for {package['name']}")
        inventory.append({**package, "notices": sorted(licenses)})

    # The embedded distribution ignores user packages and PYTHONPATH. Do not
    # enable import site or automatic processing of executable .pth directives.
    (out / "python312._pth").write_bytes(PYTHON_PATH.encode("ascii"))
    apache = Path(__file__).with_name("Apache-2.0.txt").read_bytes().replace(b"\r\n", b"\n")
    if sha256(apache).hexdigest() != APACHE_SHA256:
        raise ValueError("Apache notice changed")
    (out / "Apache-2.0.txt").write_bytes(apache)
    (out / "runtime-notices.json").write_text(json.dumps(inventory, ensure_ascii=False, indent=2) + "\n",
                                               encoding="utf-8", newline="\n")
    for item in ["python.exe", "python312.dll", "python312.zip", "LICENSE.txt", "Lib/site-packages/tzdata/zoneinfo/UTC"]:
        if not (out / item).is_file():
            raise ValueError(item)
    print(f"{len(inventory)-1} wheels, {binary_count} x64 PE files, {len(names)} archive members")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, default=ROOT / "build/windows-python.nosync/cache")
    parser.add_argument("--output", type=Path, default=ROOT / "build/windows-python.nosync/runtime/python")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    out = args.output.absolute()
    if out.exists() or out.is_symlink():
        raise FileExistsError(f"Choose an empty output location: {out}")
    check_lock()
    fetch(args.cache, args.offline)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="python-stage-", dir=out.parent) as scratch:
        stage = Path(scratch) / "python"
        stage.mkdir()
        assemble(stage, args.cache)
        stage.rename(out)
    print(out / "python.exe")


if __name__ == "__main__":
    main()
