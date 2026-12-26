"""Validate the frozen public CSVs, prepare two masked reviews and compare paired results."""
import argparse
import hashlib
import json
import random
import re
import secrets
import sys
from collections import Counter, defaultdict
from pathlib import Path
from statistics import mean

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "scientific-reasoning"))
from score import assess, load_cases, number, parse, reject_constant, unique

GROUPS = {"industry": ("i", 35), "nature": ("n", 35), "systems": ("s", 30)}
ROOT = HERE.parents[1] / "build" / "frontier"
SIDES = ("A", "B")


def read(text):
    return json.loads(text, object_pairs_hook=unique, parse_constant=reject_constant)


def dump(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, sort_keys=True)


def corpus(root):
    cases, questions, owners = {}, set(), {}
    counts = Counter()
    for group, (prefix, size) in GROUPS.items():
        path = root / group / "manifest.json"
        group_cases = load_cases(path)
        if set(group_cases) != {f"{prefix}{i:02d}" for i in range(1, size + 1)}:
            raise ValueError(f"unexpected task ids for {group}")
        for key, case in group_cases.items():
            ref, rub = case["expected"], case["rubric"]
            if (not 4 <= len(ref) <= 7 or not isinstance(rub, list)
                    or len(rub) != 4 or not all(isinstance(x, str) and x.strip() for x in rub)
                    or len(set(rub)) != 4 or case["questionSha256"] in questions
                    or not all(isinstance(case[k], str) and case[k].strip()
                               for k in ("domain", "sourceId", "sourceName", "url", "question"))):
                raise ValueError(f"invalid task or duplicated question {key}")
            src = case["sourceId"]
            if owners.setdefault(src, group) != group:
                raise ValueError(f"overlapping sources in {group}")
            questions.add(case["questionSha256"])
            counts[src] += 1
            cases[key] = dict(case, group=group)
    if max(counts.values()) > 5 or len(counts) < 24:
        raise ValueError("insufficient source diversity")
    return cases


def responses(cases, lines):
    runs = {}
    for line in lines:
        row = read(line)
        agent, key = row["agent"], row["id"]
        if key not in cases or not isinstance(agent, str) or not agent.strip() or (key, agent) in runs:
            raise ValueError("unknown or duplicated answer")
        if any(row[k] != cases[key][k] for k in ("sha256", "questionSha256")):
            raise ValueError(f"wrong input hashes for {key}")
        runs[key, agent] = row
    agents = sorted({a for _, a in runs})
    if len(agents) != 2 or len(runs) != 2 * len(cases):
        raise ValueError("one entry per task and agent required, including failures")
    return agents, runs


def diagnosis(row):
    # Deliberately omit the model's metadata, code, timing and numeric score.
    if row.get("status") != "completed":
        return ""
    try:
        value = parse(row["answer"])["diagnosis"]
    except (KeyError, ValueError, RecursionError, TypeError):
        return ""
    if not isinstance(value, str):
        return ""
    return re.sub(r"(?i)\b(?:nexo|codex|chatgpt|gpt-6\.2-sol)\b|内索", "[系统]", value.strip())


def mask(cases, runs, agents, flip=lambda: secrets.randbits(1)):
    packets, keymap = defaultdict(list), {}
    for key, case in sorted(cases.items()):
        # Each author grades only the other two authors' questions.
        for reviewer in GROUPS:
            if reviewer == case["group"]:
                continue
            order = agents[::-1] if flip() else agents
            entry = dict(id=key, question=case["question"], rubric=case["rubric"],
                         reference={k: str(v) for k, v in case["expected"].items()})
            for side, agent in zip(SIDES, order):
                row = runs[key, agent]
                if diagnosis(row):
                    obj = parse(row["answer"])
                    entry[side] = {"diagnosis": diagnosis(row), "values": {
                        k: str(obj[k]) for k in case["expected"] if number(obj.get(k))}}
                else:
                    entry[side] = None
            entry["reviewId"] = review_id(entry)
            packets[reviewer].append(entry)
            keymap[reviewer, key] = dict(zip(SIDES, order))
    return packets, keymap


def review_id(entry):
    return hashlib.sha256(dump(entry).encode()).hexdigest()[:16]


def seal(packets, keymap, output):
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    mapping = {}
    for name, rows in packets.items():
        content = "".join(dump(r) + "\n" for r in rows)
        (output / f"{name}.jsonl").write_bytes(content.encode())
        mapping[name] = {"sha256": hashlib.sha256(content.encode()).hexdigest(),
                         "order": {r["id"]: keymap[name, r["id"]] for r in rows}}
    (output / "key.json").write_text(dump(mapping), encoding="utf-8")


def unseal(cases, runs, agents, folder):
    mapping = read((folder / "key.json").read_text(encoding="utf-8"))
    # Rebuild blinded packets to detect a stale key, edited rubric or changed answer.
    bits = iter(mapping[name]["order"][key]["A"] != agents[0]
                for key, case in sorted(cases.items()) for name in GROUPS if name != case["group"])
    packets, keymap = mask(cases, runs, agents, lambda: next(bits))
    ratings = defaultdict(list)
    for name, rows in packets.items():
        content = "".join(dump(r) + "\n" for r in rows)
        if (hashlib.sha256(content.encode()).hexdigest() != mapping[name]["sha256"]
                or (folder / f"{name}.jsonl").read_bytes() != content.encode()):
            raise ValueError(f"mismatched review packet {name}")
        todo = {r["id"]: r["reviewId"] for r in rows}
        for line in (folder / f"{name}.marks.jsonl").read_text(encoding="utf-8").splitlines():
            mark = read(line)
            key = mark["id"]
            if (key not in todo or mark.get("reviewId") != todo[key]
                    or mapping[name]["order"][key] != keymap[name, key]):
                raise ValueError(f"bad review key in {name}")
            del todo[key]
            for side in SIDES:
                agent, code = keymap[name, key][side], mark[side]
                if (not isinstance(code, str) or not re.fullmatch("[01]{4}", code)
                        or (not diagnosis(runs[key, agent]) and code != "0000")):
                    raise ValueError(f"invalid marks for {key}")
                ratings[key, agent].append(code)
        if todo:
            raise ValueError(f"missing marks in {name}")
    return ratings


def summarize(cases, runs, agents, ratings):
    by_agent = {}
    for agent in agents:
        per_task = {}
        for key, case in cases.items():
            score = assess(case, runs[key, agent])
            x, y = ratings[key, agent]
            checks = [int(i == j == "1") for i, j in zip(x, y)]
            per_task[key] = dict(score, checks=checks, points=sum(checks),
                                 full=score["task_correct"] and all(checks),
                                 ratings=[x, y], disagreement=sum(i != j for i, j in zip(x, y)))
        by_agent[agent] = per_task
    report = {"cases": by_agent}
    for group in ["all", *GROUPS]:
        keys = [k for k, c in cases.items() if group == "all" or c["group"] == group]
        if not keys:
            continue
        summary = report[group] = {"n": len(keys), "agents": {}}
        for label, data in by_agent.items():
            summary["agents"][label] = {
                k: sum(data[i][k] for i in keys)
                for k in ("numbers_correct", "numbers_total", "task_correct", "points", "full", "disagreement")
            }
        left, right = map(by_agent.get, agents)
        for k in ("full", "points", "task_correct"):
            delta = {i: left[i][k] - right[i][k] for i in keys}
            summary[k] = dict(wins=sum(x > 0 for x in delta.values()),
                              ties=sum(x == 0 for x in delta.values()),
                              losses=sum(x < 0 for x in delta.values()),
                              mean_delta=mean(delta.values()), interval=interval(cases, delta))
    return report


def interval(cases, delta):
    # Paired cluster bootstrap within each subject family. Preserve the
    # original family weights, resample whole sources rather than questions.
    grouped = defaultdict(lambda: defaultdict(list))
    for key, value in delta.items():
        c = cases[key]
        grouped[c["group"]][c["sourceId"]].append(value)
    strata = []
    for group in grouped.values():
        clusters = [(sum(v), len(v)) for v in group.values()]
        strata.append((sum(n for _, n in clusters), clusters))
    rng, samples = random.Random(20261226), []
    for _ in range(10000):
        total = 0
        for size, clusters in strata:
            sample = rng.choices(clusters, k=len(clusters))
            total += size * sum(x for x, _ in sample) / sum(n for _, n in sample)
        samples.append(total / len(delta))
    samples.sort()
    return [samples[249], samples[9749]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("validate", "mask", "score"))
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--results", type=Path)
    parser.add_argument("--review", type=Path)
    args = parser.parse_args()
    cases = corpus(args.root)
    if args.action == "validate":
        print(dump(dict(tasks=len(cases), sources=len({c["sourceId"] for c in cases.values()}),
                        metrics=sum(len(c["expected"]) for c in cases.values()))))
        return
    if not args.results or not args.review:
        parser.error("--results and --review are required")
    with args.results.open(encoding="utf-8") as stream:
        agents, runs = responses(cases, stream)
    if args.action == "mask":
        seal(*mask(cases, runs, agents), args.review)
    else:
        ratings = unseal(cases, runs, agents, args.review)
        print(dump(summarize(cases, runs, agents, ratings)))


if __name__ == "__main__":
    main()
