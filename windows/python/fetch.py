"""Fetch only the locked official binary distributions. Never executes wheel code."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[2]
LOCK = json.loads(Path(__file__).with_name("runtime-lock.json").read_text(encoding="utf-8"))


def matches(file, info):
    return (file.is_file() and not file.is_symlink() and file.stat().st_size == info["size"]
            and sha256(file.read_bytes()).hexdigest() == info["sha256"])


def fetch(cache, offline=False):
    cache.mkdir(parents=True, exist_ok=True)

    def acquire(info):
        name = info["filename"]
        url = urlparse(info["url"])
        allowed = "www.python.org" if info is LOCK["interpreter"] else "files.pythonhosted.org"
        if (url.scheme != "https" or url.netloc != allowed or name != Path(url.path).name
                or any(ch in name for ch in "/\\:") or not name.endswith((".whl", ".zip"))):
            raise ValueError(name)
        target = cache / name
        if matches(target, info):
            return
        if offline:
            raise ValueError(f"Missing or invalid offline cache entry: {name}")
        tmp = target.with_suffix(target.suffix + ".part")
        if tmp.is_symlink():
            raise ValueError("Unsafe cache path")
        subprocess.run(["curl", "-q", "--fail", "--silent", "--show-error", "--retry", "3",
                        "--max-time", "150", "--proto", "=https", info["url"], "--output", str(tmp)],
                       check=True)
        if not matches(tmp, info):
            raise ValueError(f"SHA-256 or length mismatch: {name}")
        tmp.replace(target)
        print("Verified", name, flush=True)

    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(acquire, [LOCK["interpreter"], *LOCK["wheels"]]))


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    fetch(parser.parse_args().cache)
