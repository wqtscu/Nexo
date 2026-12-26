"""Restore optional study fixtures from the user's own local files. No network access."""
import argparse
import base64
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import tempfile


ROOT = Path(__file__).resolve().parents[1]
# SHA-256 of the canonical CSV and the finished bundle, respectively.
HASHES = {
    "astronomy": (
        "ecfbd95c0019bc38c3e93a92b1d0100a6a3ba0894f2bc6184a725d09ecaf8491",
        "db03281e041f1d9b26a6efe4e248e13870a34df47b683f58f7b17f1fad66adfc"),
    "climatology": (
        "34f890c4d169d999cee5ed23d20442481d6b865849442626c8354e5e5e4696d1",
        "dd7086e3a608fee86b45eca4f96bc50dc8ac96f7dc83c0b8469cff7e2de3d5b2"),
    "geophysics": (
        "669f27bf0f6e5556db3449c876cf08a5ebd69f90832c7bea7611eef4567e9b60",
        "3a2b121f358fd42de796122602475e6dffe4f7611d8f402d2bb6d78dfdb6fe7d"),
}
MARKER = b"__NEXO_CSV_BASE64__"


def checked(path):
    """Reject links (including dangling links and Windows junctions) before use."""
    path = path.absolute()
    for p in (*reversed(path.parents), path):
        try:
            meta = p.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(meta.st_mode) or getattr(meta, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f"Links are not allowed: {p}")
    return path


def read(path):
    path = checked(path)
    if not path.is_file() or path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError(f"Expected a regular file of at most 8 MiB: {path}")
    return path.read_bytes()


def canonical(columns, rows):
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(columns)
    writer.writerows(rows)
    return out.getvalue().encode()


def annual(data, column):
    # GISTEMP v4 uses a descriptive line above its CSV header.
    rows = csv.reader(io.StringIO(data.decode("utf-8-sig")))
    for row in rows:
        header = [v.strip().lower() for v in row]
        if column in header and "year" in header:
            break
    else:
        raise ValueError(f"Missing year / {column} columns")
    if header.count(column) != 1 or header.count("year") != 1:
        raise ValueError("Duplicate climate column")
    years = {}
    for row in rows:
        if not row:
            continue
        year = int(row[header.index("year")])
        if 1880 <= year <= 2020:
            if year in years:
                raise ValueError(f"Duplicate year {year}")
            years[year] = float(row[header.index(column)])
    if len(years) != 141:
        raise ValueError("Expected each year from 1880 to 2020")
    return years


def prepare(key, data, temperature):
    if hashlib.sha256(data).hexdigest() == HASHES[key][0]:
        if key == "climatology" and temperature:
            raise ValueError("Omit --temperature when using the prepared climate CSV")
        return data
    if key == "astronomy":
        lines = iter(data.decode("utf-8-sig").splitlines())
        header = next(lines, "").split()
        fields = "CID IDSURVEY zHD m_b_corr MU_SH0ES CEPH_DIST IS_CALIBRATOR USED_IN_SH0ES_HF x1 FITPROB".split()
        if any(header.count(name) != 1 for name in fields):
            raise ValueError("Expected Pantheon+SH0ES.dat or the exact astronomy CSV")
        indices = [header.index(name) for name in fields]
        return canonical(fields, ([row[i] for i in indices] for row in map(str.split, lines) if row))
    if key == "geophysics":
        rows = csv.reader(io.StringIO(data.decode("utf-8-sig")))
        if next(rows, None) != ["rownames", "waiting", "duration"]:
            raise ValueError("Expected MASS geyser.csv or the exact geophysics CSV")
        return canonical(["event", "wait_before_min", "duration_min"],
                         ((int(n), int(wait), float(duration)) for n, wait, duration in rows))
    if not temperature:
        raise ValueError("Climate CSV SHA-256 mismatch. Raw CI95 input also requires --temperature")
    uncertainty = annual(data, "total_ci95")
    anomaly = annual(read(temperature), "j-d")
    return canonical(["year", "annual_anomaly_c", "total_ci95_c"],
                     ((year, anomaly[year], uncertainty[year]) for year in range(1880, 2021)))


def restore(args):
    studies = ROOT / "resources" / "studies"
    index = json.loads(read(studies / "index.json"))["items"]
    missing = {}
    for key, (csv_hash, agent_hash) in HASHES.items():
        source = getattr(args, key)
        if not source:
            continue
        if [item["sha256"] for item in index if item["key"] == key] != [csv_hash]:
            raise ValueError(f"{key}: unexpected study index")
        data = prepare(key, read(source), args.temperature)
        if hashlib.sha256(data).hexdigest() != csv_hash:
            raise ValueError(f"{key}: CSV SHA-256 mismatch. Check the source version and record order")
        template = read(ROOT / "scripts" / "study-recipes" / (key + ".json")).replace(b"\r\n", b"\n")
        agent = template.replace(MARKER, base64.b64encode(data))
        if template.count(MARKER) != 1 or hashlib.sha256(agent).hexdigest() != agent_hash:
            raise ValueError(f"{key}: invalid recipe or agent SHA-256 mismatch")
        for path, payload in [(studies / key / "data.csv", data),
                              (ROOT / "resources" / "agent-catalog" / (key + ".nexoagent"), agent)]:
            if not checked(path).exists():
                missing[path] = payload
            elif read(path) != payload:
                raise ValueError(f"Refusing to replace {path}")

    # Validate all inputs and destinations first. Hard-link only completed files;
    # link() fails if a destination appears after the preceding checks.
    for path, payload in missing.items():
        checked(path.parent).mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=path.parent) as staging:
            staged = Path(staging) / "payload"
            staged.write_bytes(payload)
            os.link(staged, checked(path))
        print("Restored", path.relative_to(ROOT))
    print("All requested CSV and agent hashes verified.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--astronomy", type=Path, help="Pantheon+SH0ES.dat or snapshot CSV")
    parser.add_argument("--climatology", type=Path, help="GISTEMP_annual_CI95.csv or snapshot CSV")
    parser.add_argument("--temperature", type=Path, help="GISTEMP v4 GLB.Ts+dSST.csv for raw climate input")
    parser.add_argument("--geophysics", type=Path, help="MASS geyser.csv or snapshot CSV")
    options = parser.parse_args()
    if not any(getattr(options, key) for key in HASHES) or (options.temperature and not options.climatology):
        parser.error("Choose at least one study. --temperature requires --climatology")
    try:
        restore(options)
    except (ValueError, KeyError, TypeError, IndexError, csv.Error, OSError) as error:
        parser.error(str(error))
