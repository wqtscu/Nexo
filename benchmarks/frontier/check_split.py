"""Check a fresh batch against previous batches without displaying any questions or scores."""
import argparse
import hashlib
import re
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

from evaluate import corpus, dump, read


def normalized(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def source_url(value):
    u = urlsplit(value)
    if u.scheme not in {"https", "http"} or not u.hostname:
        raise ValueError("invalid source URL")
    if u.hostname == "archive.ics.uci.edu":
        dataset = re.match(r"^/(?:static/public|dataset)/(\d+)(?:/|$)", u.path)
        if dataset:
            return "uci/" + dataset.group(1)
    return u.hostname + u.path.rstrip("/") + ("?" + u.query if u.query else "")


def signatures(row):
    text = row["question"]
    if (hashlib.sha256(text.encode()).hexdigest() != row["questionSha256"]
            or not re.fullmatch("[a-f0-9]{64}", row["sha256"])):
        raise ValueError("invalid manifest digest")
    result = {"table": row["sha256"], "question": normalized(text), "sourceURL": source_url(row["url"])}
    for field in ("sourceId", "sourceName"):
        if field in row:
            result[field] = normalized(row[field])
    if not all(result.values()):
        raise ValueError("missing identity")
    return result


def verify(current, previous):
    # Legacy manifests have a source URL but no separate identifier or source title.
    if not current or not previous:
        raise ValueError("empty batch")
    seen = {item for batch in previous for row in batch for item in signatures(row).items()}
    duplicates = set()
    if not seen or not all(previous):
        raise ValueError("empty prior manifest")
    local, owners = set(), {}
    for row in current:
        fields = signatures(row)
        for item in fields.items():
            if item[0] in {"sourceURL", "sourceName"}:
                if owners.setdefault(item, fields["sourceId"]) != fields["sourceId"]:
                    raise ValueError("one source has multiple identifiers")
            if item in seen or (item[0] in {"question", "table"} and item in local):
                duplicates.add(item[0])
            local.add(item)
    if duplicates:
        raise ValueError("overlap detected in " + ", ".join(sorted(duplicates)))
    return dict(tasks=len(current), sources=sum(k == "sourceId" for k, v in local),
                prior_tasks=sum(map(len, previous)), overlaps=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--prior", type=Path, required=True, nargs="+",
                        help="Previously generated batch directories or retained manifest JSON files")
    args = parser.parse_args()
    old = [list(corpus(p).values()) if p.is_dir() else read(p.read_text(encoding="utf-8")) for p in args.prior]
    print(dump(verify(list(corpus(args.root).values()), old)))


if __name__ == "__main__":
    main()
