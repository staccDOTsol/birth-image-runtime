"""Reduce two pinned public runtime indexes to observations, entirely offline."""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "observations.jsonl"
SOURCES = {
    "nov": ("f1602fce3ed466f9e9eb9d70f000852c8b2ad26f",
            "4296056da58856e7f1149f08864e1eafd6598aa987f4396f3c463857141a3f5e"),
    "dec": ("d2f0841ef3a1458d67acc1a290e87a5e4b5a1856",
            "c2105405fb717dd39370d533bd515a77825b11be7ad7eb4b739f8cedcf28c6f4"),
}
SCRIPT = re.compile(r"[a-zA-Z0-9_.-]+\.mjs")
HEARTBEAT = re.compile(r"\b(?:tick|alive|sealed)\b", re.I)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def public_key(row):
    account = row.get("solana") or ""
    if isinstance(account, dict):
        return account.get("public_key") or ""
    return account


def aliases(rows):
    """Map a source prefix to ALL matching rows, including unidentified rows."""
    ids = {}
    prefixes = defaultdict(set)
    for idx, row in enumerate(rows):
        key = row.get("birth_id")
        if key:
            if key in ids:
                raise ValueError("duplicate birth ID")
            ids[key] = idx
        account = public_key(row)
        if len(account) >= 8:
            prefixes[account[:8]].add(idx)
    return ids, prefixes


def comms_audit(rows, names):
    """Count same-name references after a basic liveness filter. Export no text."""
    counts = Counter(rows=0, empty=0, heartbeat=0, retained=0, filename_mentions=0)
    for agent in rows:
        items = agent.get("comms") or []
        if isinstance(items, dict):
            items = items.get("items") or []
        for message in items:
            counts["rows"] += 1
            text = str(message.get("text") or "").strip()
            if not text:
                counts["empty"] += 1
            elif HEARTBEAT.search(text):
                counts["heartbeat"] += 1
            else:
                counts["retained"] += 1
                tokens = set(re.findall(r"[a-zA-Z0-9_.-]+\.mjs\b", text))
                if names & tokens:
                    counts["filename_mentions"] += 1
    return counts


def source(row, move, ids, prefixes):
    sender = move.get("from")
    if move.get("source") == "birth":
        if not sender:
            return "birth_no_sender", None
        if sender != row.get("parent_birth_id"):
            return "birth_conflict", None
        if sender not in ids:
            return "birth_missing_parent", None
        return "birth", ids[sender]
    if move.get("source") or not sender or len(sender) != 8:
        return "unresolved", None
    matches = prefixes.get(sender, set())
    if len(matches) != 1:
        return ("ambiguous" if matches else "unresolved"), None
    return "prefix", next(iter(matches))


def reduce_index(data):
    rows = data["agents"]
    ids, prefixes = aliases(rows)
    agents = []
    events = []
    excluded = Counter()
    total = 0
    for idx, row in enumerate(rows):
        if row.get("birth_id"):
            parent = row.get("parent_birth_id")
            agents.append(dict(row=idx, generation=row["generation"],
                               parent=ids.get(parent, "missing") if parent else None))
        for offset, move in enumerate(row.get("moves") or []):
            total += 1
            direction = move.get("dir")
            name = move.get("name")
            at = move.get("at")
            if not row.get("birth_id"):
                excluded["no_actor"] += 1
                continue
            if direction not in ("in", "out"):
                excluded["other_direction"] += 1
                continue
            if not name or not SCRIPT.fullmatch(name):
                excluded["unnamed_or_invalid"] += 1
                continue
            if type(at) is not int or not 0 < at <= data["at"]:
                excluded["invalid_time"] += 1
                continue
            event = dict(row=idx, move=offset, at=at, name=name, direction=direction)
            if row.get("t0") and at < row["t0"]:
                event["before_t0"] = True
            if direction == "in":
                size = move.get("bytes")
                if type(size) is not int or size <= 0:
                    excluded["no_positive_size"] += 1
                    continue
                kind, sender = source(row, move, ids, prefixes)
                if sender == idx:
                    excluded["self"] += 1
                    continue
                event.update(bytes=size, source=kind)
                if sender is not None:
                    event["sender"] = sender
                if move.get("ran") is True:
                    event["reported_ran"] = True
            events.append(event)
    # Never use a prefix mapping to a row without an identified agent.
    known = set(ids.values())
    for event in events:
        if "sender" in event and event["sender"] not in known:
            del event["sender"]
            event["source"] = "unresolved"
    events.sort(key=lambda e: (e["at"], e["row"], e["move"]))
    receiver_rows = {e["row"] for e in events if e["direction"] == "in"}
    audit = dict(rows=len(rows), identified=len(agents), moves=total,
                 distinct_keys=len({public_key(rows[i]) for i in known} - {""}),
                 receiver_keys=len({public_key(rows[i]) for i in receiver_rows} - {""}),
                 excluded=dict(excluded), included=len(events),
                 comms=comms_audit(rows, {e["name"] for e in events}))
    return audit, agents, events


def project(label, raw):
    revision, digest = SOURCES[label]
    if sha(raw) != digest:
        raise ValueError(f"{label} index SHA-256 mismatch")
    data = json.loads(raw)
    audit, agents, events = reduce_index(data)
    header = dict(schema="birth-observations/1", snapshot=label, at=data["at"],
                  revision=revision, path="live/index.json", sha256=digest, audit=audit)
    return [header, *agents, *events]


def build(paths):
    lines = []
    for label, path in zip(SOURCES, paths):
        for record in project(label, path.read_bytes()):
            lines.append(json.dumps(record, sort_keys=True, separators=(",", ":")))
    return ("\n".join(lines) + "\n").encode("ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("nov", type=Path)
    parser.add_argument("dec", type=Path)
    parser.add_argument("--check", action="store_true", help="compare with the bundled fixture")
    args = parser.parse_args()
    result = build([args.nov, args.dec])
    if args.check:
        if result != FIXTURE.read_bytes():
            raise ValueError("observations differ")
        print("Verified both pinned indexes and all observations", sha(result))
    else:
        sys.stdout.buffer.write(result)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
