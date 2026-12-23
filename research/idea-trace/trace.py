"""Replay the Birth runtime's archived move records. No network or runtime required."""

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
FIXTURE_SHA = "dcb3d7ab0b638406043a2edcf5a6e3734875319f930307e89a0e87cc4d59061d"
EXAMPLES = ("rent_guard2.mjs", "teaching_1.mjs", "teaching_2.mjs", "answer_bid.mjs")
LIMIT = ("Historical records only. A filename and byte count are a proxy. "
         "Peer links are candidates. No payload equality, execution or causality established.")


def load(path=HERE / "observations.jsonl"):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != FIXTURE_SHA:
        raise ValueError("observation SHA-256 mismatch")
    snapshots = {}
    for line in raw.splitlines():
        record = json.loads(line)
        if "schema" in record:
            agents, events = {}, []
            snapshots[record["snapshot"]] = record, agents, events
        elif "generation" in record:
            agents[record["row"]] = record
        else:
            events.append(record)
    return snapshots


def root(agents, row):
    """Require a complete, generation-consistent path to a recorded gen-1 root."""
    visited = set()
    while row in agents and row not in visited:
        visited.add(row)
        node = agents[row]
        parent = node["parent"]
        if parent is None:
            return row if node["generation"] == 1 else None
        if parent not in agents or agents[parent]["generation"] + 1 != node["generation"]:
            return None
        row = parent
    return None


def locator(event):
    return f'{event["row"]}/{event["move"]}'


def cohort(key, receipts, agents, roots, sends):
    """Time-ordered first receipts. Each actor gets at most one incoming edge."""
    name, size = key
    first, paths, edges = {}, {}, []
    for r in receipts:
        dst = r["row"]
        if dst in first:
            continue
        first[dst] = r
        sender = r.get("sender")
        if sender is None or sender == dst:
            continue
        earlier = first.get(sender)
        edge = dict(sender=sender, receiver=dst, receipt=locator(r), at=r["at"])
        if r["source"] == "birth":
            if (agents[dst]["parent"] != sender or
                    agents[dst]["generation"] != agents[sender]["generation"] + 1 or
                    not earlier or earlier["at"] >= r["at"]):
                continue
            edge.update(kind="parent", prior=locator(earlier),
                        receipt_gap_s=r["at"] - earlier["at"])
        elif r["source"] == "prefix":
            # Size is absent on outbound records. Do not infer the exact send.
            possible = [s for s in sends.get((sender, name), []) if s["at"] < r["at"]]
            if not possible:
                continue
            lags = [r["at"] - s["at"] for s in possible]
            edge.update(kind="peer_candidate", sends=[locator(s) for s in possible],
                        gap_range_s=[min(lags), max(lags)])
            # A peer can begin a path with a send alone. To extend a chain, all
            # candidate sends must come strictly after this sender's own receipt.
            if not earlier or any(s["at"] <= earlier["at"] for s in possible):
                earlier = None
        else:
            continue
        left, right = roots[sender], roots[dst]
        edge["cross_family"] = None if None in (left, right) else left != right
        edges.append(edge)
        prefix = paths.get(sender, [sender]) if earlier else [sender]
        # A send-only origin can later receive its own label back. Count the
        # return as a link, but keep only the suffix with distinct actors.
        if dst in prefix:
            prefix = prefix[prefix.index(dst) + 1:]
        paths[dst] = prefix + [dst]

    times = [rec["at"] for rec in first.values()]
    longest = max(paths.values(), key=len, default=[])
    return dict(name=name, bytes=size, receipts=len(receipts), reach=len(first),
                first_at=times[0], second_s=times[1] - times[0] if len(times) > 1 else None,
                span_s=times[-1] - times[0] if len(times) > 1 else None,
                families=len({roots[k] for k in first} - {None}),
                unknown_family=sum(roots[k] is None for k in first),
                generations=sorted({agents[k]["generation"] for k in first}),
                parent_links=sum(e["kind"] == "parent" for e in edges),
                cross_family_candidates=sum(e["cross_family"] is True for e in edges),
                depth=max(0, len(longest) - 1), longest_path=longest, links=edges,
                first_receipts=[dict(ref=locator(r), at=r["at"], elapsed_s=r["at"] - times[0],
                                     generation=agents[k]["generation"], root=roots[k],
                                     source=r["source"], before_t0=bool(r.get("before_t0")))
                                for k, r in first.items()],
                before_t0=sum(bool(r.get("before_t0")) for r in first.values()))


def analyze(agents, events, exclude_early=False):
    groups, sends = defaultdict(list), defaultdict(list)
    roots = {k: root(agents, k) for k in agents}
    inbound = []
    ordered = sorted(events, key=lambda e: (e["at"], e["row"], e["move"]))
    for event in ordered:
        if exclude_early and event.get("before_t0"):
            continue
        if event["direction"] == "out":
            sends[event["row"], event["name"]].append(event)
        else:
            inbound.append(event)
            groups[event["name"], event["bytes"]].append(event)
    results = [cohort(key, group, agents, roots, sends) for key, group in sorted(groups.items())]
    summary = dict(receipts=len(inbound), receivers=len({r["row"] for r in inbound}),
                   sources=dict(Counter(r["source"] for r in inbound)),
                   before_t0=sum(bool(r.get("before_t0")) for r in inbound),
                   reported_ran=sum(bool(r.get("reported_ran")) for r in inbound),
                   cohorts=len(results), repeated=sum(c["reach"] > 1 for c in results),
                   multiple_families=sum(c["families"] > 1 for c in results),
                   multiple_generations=sum(len(c["generations"]) > 1 for c in results),
                   parent_links=sum(c["parent_links"] for c in results),
                   peer_candidates=sum(e["kind"] == "peer_candidate"
                                       for c in results for e in c["links"]),
                   cross_family_candidates=sum(c["cross_family_candidates"] for c in results),
                   max_depth=max((c["depth"] for c in results), default=0))
    return summary, results


def report(snapshots, names=None, snapshot=None, exclude_early=False):
    runs = []
    for label, (meta, agents, events) in snapshots.items():
        if snapshot and label != snapshot:
            continue
        summary, groups = analyze(agents, events, exclude_early)
        selected = [g for g in groups if not names or g["name"] in names]
        run = dict(source=meta, snapshot_totals=summary, cohorts=selected)
        if not exclude_early:
            run["excluding_before_t0"] = analyze(agents, events, True)[0]
        runs.append(run)
    return dict(schema="birth-idea-trace/1", fixture_sha256=FIXTURE_SHA, limit=LIMIT,
                exclude_before_t0=exclude_early, runs=runs)


def encode(data):
    return (json.dumps(data, sort_keys=True, indent=2) + "\n").encode("ascii")


def evidence(snapshots):
    result = report(snapshots, EXAMPLES)
    result["full_report_sha256"] = hashlib.sha256(encode(report(snapshots))).hexdigest()
    return encode(result)


def utc(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")


def render(result, detailed):
    print(LIMIT)
    if result["exclude_before_t0"]:
        print("Sensitivity run excluding moves before the row's t0.")
    for run in result["runs"]:
        src, total = run["source"], run["snapshot_totals"]
        print(f'\n{src["snapshot"]} snapshot | {utc(src["at"])} | {total["receipts"]} receipts, '
              f'{total["repeated"]}/{total["cohorts"]} groups reached multiple receivers')
        print(f'Max depth {total["max_depth"]} | {total["parent_links"]} parent links | '
              f'{total["cross_family_candidates"]} possible cross-family peer links | '
              f'{total["before_t0"]} receipts before t0')
        if "excluding_before_t0" in run:
            check = run["excluding_before_t0"]
            print(f'Excluding pre-t0 records leaves {check["parent_links"]} parent links '
                  f'and {check["cross_family_candidates"]} cross-family candidates.')
        if not run["cohorts"]:
            print("No eligible receipts here.")
            continue
        print("selected filename              bytes reach roots unknown gens   span(s) depth peer* parent")
        for g in run["cohorts"]:
            span = "-" if g["span_s"] is None else str(g["span_s"])
            gens = ",".join(str(n) for n in g["generations"])
            print(f'{g["name"]:<30} {g["bytes"]:>5} {g["reach"]:>5} {g["families"]:>5} '
                  f'{g["unknown_family"]:>7} {gens:>4} {span:>9} {g["depth"]:>5} '
                  f'{g["cross_family_candidates"]:>5} {g["parent_links"]:>6}')
            if detailed:
                print("  First receipts by agent row/move offset")
                for r in g["first_receipts"]:
                    family = "?" if r["root"] is None else r["root"]
                    flag = " [before t0]" if r["before_t0"] else ""
                    print(f'  {utc(r["at"])}  +{r["elapsed_s"]}s  {r["ref"]}  '
                          f'gen {r["generation"]}, root {family}, {r["source"]}{flag}')
                for e in g["links"]:
                    if e["kind"] == "parent":
                        info = f'parent receipt {e["prior"]} (+{e["receipt_gap_s"]}s)'
                    else:
                        lo, hi = e["gap_range_s"]
                        info = f'possible sends {", ".join(e["sends"])} (+{lo}..{hi}s)'
                    print(f'  {utc(e["at"])}  {info} -> {e["receipt"]}')
    print("\n* Possible cross-family links. Reach counts birth IDs. Span covers first receipts. "
          "Snapshots overlap.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", choices=("nov", "dec"))
    parser.add_argument("--idea", help="exact script filename, including .mjs")
    parser.add_argument("--exclude-before-t0", action="store_true",
                        help="sensitivity run without events before the reporting row's t0")
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--json", action="store_true", help="all matching cohorts and links")
    output.add_argument("--check", action="store_true", help="verify the complete archived replay")
    output.add_argument("--evidence", action="store_true", help="write reference evidence to stdout")
    args = parser.parse_args()
    snapshots = load()
    if args.check or args.evidence:
        if args.snapshot or args.idea is not None or args.exclude_before_t0:
            parser.error("reference evidence requires both complete snapshots")
        replay = evidence(snapshots)
        if args.check:
            if replay != (HERE / "evidence.json").read_bytes():
                raise ValueError("reference evidence mismatch")
            print("Verified observations, full replay and sensitivity results", hashlib.sha256(replay).hexdigest())
        else:
            sys.stdout.buffer.write(replay)
        return
    names = None if args.json else EXAMPLES
    if args.idea is not None:
        names = (args.idea,)
    result = report(snapshots, names, args.snapshot, args.exclude_before_t0)
    if args.idea is not None and not any(run["cohorts"] for run in result["runs"]):
        parser.error("no matching eligible receipt")
    if args.json:
        sys.stdout.buffer.write(encode(result))
    else:
        render(result, args.idea is not None)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
