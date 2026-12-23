"""Offline regression tests. Small constructed records only test algorithm boundaries."""

import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent


def module(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


build = module("build_fixture")
trace = module("trace")


def invoke(*args):
    return subprocess.run([sys.executable, "-I", "-B", str(HERE / "trace.py"), *args],
                          cwd=HERE.parent, text=True, capture_output=True)


class ArchiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshots = trace.load()
        cls.nov, cls.dec = trace.report(cls.snapshots)["runs"]

    def group(self, run, name, size):
        found = [g for g in run["cohorts"] if (g["name"], g["bytes"]) == (name, size)]
        self.assertEqual(len(found), 1)
        return found[0]

    def test_complete_rebuild_of_evidence(self):
        self.assertEqual(trace.evidence(self.snapshots), (HERE / "evidence.json").read_bytes())
        self.assertEqual(invoke("--check").returncode, 0)
        result = invoke("--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        digest = hashlib.sha256(result.stdout.encode()).hexdigest()
        self.assertEqual(digest, json.loads((HERE / "evidence.json").read_bytes())["full_report_sha256"])

    def test_coverage_and_overlapping_archives(self):
        for run, counts in [(self.nov, (215, 84, 38, 37, 21, 11, 9, 7)),
                            (self.dec, (1003, 312, 40, 40, 167, 25, 7, 6))]:
            meta, totals = run["source"], run["snapshot_totals"]
            audit = meta["audit"]
            self.assertEqual(audit["moves"], audit["included"] + sum(audit["excluded"].values()))
            self.assertEqual((audit["moves"], totals["receipts"], totals["receivers"],
                              audit["receiver_keys"], totals["cohorts"], totals["repeated"],
                              totals["multiple_families"], totals["multiple_generations"]), counts)
            self.assertEqual(audit["comms"]["filename_mentions"], 0)
            self.assertEqual(totals["max_depth"], 1)
            self.assertEqual((meta["revision"], meta["sha256"]), build.SOURCES[meta["snapshot"]])
        a, b = [self.group(r, "teaching_1.mjs", 162) for r in (self.nov, self.dec)]
        self.assertEqual(a["first_at"], b["first_at"])
        self.assertEqual((a["reach"], b["reach"]), (2, 1))

    def test_peer_timing_and_provenance(self):
        g = self.group(self.nov, "teaching_1.mjs", 162)
        self.assertEqual((g["receipts"], g["families"], g["second_s"], g["span_s"]), (2, 2, 7, 7))
        self.assertEqual([e["receipt"] for e in g["links"]], ["353/2", "354/2"])
        self.assertTrue(all(e["sends"] == ["355/0", "355/1"] for e in g["links"]))
        self.assertEqual([e["gap_range_s"] for e in g["links"]], [[53, 74], [60, 81]])
        self.assertEqual(g["cross_family_candidates"], 2)
        self.assertEqual(self.group(self.nov, "teaching_2.mjs", 162)["longest_path"], [354, 357])
        self.assertEqual(self.group(self.dec, "teaching_1.mjs", 162)["links"], [])

    def test_parent_timing_and_sensitivity(self):
        g = self.group(self.nov, "answer_bid.mjs", 45)
        self.assertEqual([e["receipt_gap_s"] for e in g["links"]], [1895, 2209, 2368, 4153])
        self.assertEqual(g["longest_path"], [183, 43])
        for run, links, peer, before in [(self.nov, 6, 3, 30), (self.dec, 1, 0, 272)]:
            base, strict = run["snapshot_totals"], run["excluding_before_t0"]
            self.assertEqual((base["parent_links"], base["before_t0"]), (links, before))
            self.assertEqual(strict["parent_links"], 0)
            self.assertEqual(strict["cross_family_candidates"], peer)
            self.assertEqual(strict["receipts"], base["receipts"] - before)

    def test_root_coverage_and_unresolved_senders(self):
        group = self.group(self.nov, "rent_guard2.mjs", 83)
        self.assertEqual((group["receipts"], group["reach"], group["families"]), (15, 9, 7))
        self.assertEqual((group["second_s"], group["span_s"]), (225, 3737))
        self.assertEqual((group["parent_links"], group["cross_family_candidates"]), (2, 0))
        g = self.group(self.dec, "rent_guard2.mjs", 83)
        self.assertEqual((g["families"], g["unknown_family"], g["depth"]), (4, 3, 0))
        strict = trace.report(self.snapshots, snapshot="nov", exclude_early=True)["runs"][0]
        g = self.group(strict, "rent_guard2.mjs", 83)
        self.assertEqual((g["reach"], g["families"], g["span_s"]), (7, 7, 179))

    def test_variant_timeline_does_not_inflate_depth(self):
        events = {trace.locator(e): e for e in self.snapshots["nov"][2]}
        r, b, s = (events[k] for k in ["310/3", "40/2", "40/5"])
        self.assertTrue(r["reported_ran"])
        self.assertEqual((r["name"], r["bytes"]), ("rent_guard2.mjs", 83))
        self.assertEqual((b["source"], b["sender"], b["name"], b["bytes"]),
                         ("birth", 310, "learned_rent_guard2.mjs", 108))
        self.assertEqual((s["direction"], s["name"]), ("out", "rent_guard2.hop2.mjs"))
        self.assertEqual((b["at"] - r["at"], s["at"] - b["at"]), (1682, 64))
        self.assertTrue(b["before_t0"])
        self.assertEqual(self.group(self.nov, b["name"], 108)["depth"], 0)

    def test_cli_from_another_directory(self):
        result = invoke()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Historical records only", result.stdout)
        self.assertIn("Excluding pre-t0 records leaves 0 parent links", result.stdout)
        focus = invoke("--snapshot", "nov", "--idea", "teaching_1.mjs")
        self.assertEqual(focus.returncode, 0, focus.stderr)
        self.assertIn("355/0, 355/1 (+53..74s) -> 353/2", focus.stdout)
        self.assertNotIn("dec snapshot", focus.stdout)
        self.assertEqual(invoke("--idea", "unknown.mjs").returncode, 2)

    def test_digest_guards(self):
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            build.project("nov", b"{}")
        with tempfile.TemporaryDirectory() as temp:
            changed = Path(temp) / "altered.jsonl"
            changed.write_bytes(build.FIXTURE.read_bytes() + b"\n")
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                trace.load(changed)


def node(generation=1, parent=None):
    return dict(generation=generation, parent=parent)


def incoming(row, at, sender=None, kind="unresolved", size=10, move=0):
    return dict(row=row, at=at, sender=sender, source=kind, bytes=size,
                direction="in", move=move, name="example.mjs")


def outgoing(row, at, move=1):
    return dict(row=row, at=at, move=move, direction="out", name="example.mjs")


class BoundaryTests(unittest.TestCase):
    def test_preprocessing_and_minimization(self):
        incoming_move = dict(at=10, name="x.mjs", dir="in", bytes=10,
                             **{"from": "abcdefgh", "result": "omit"})
        rows = [
            dict(birth_id="one", solana="abcdefgh1", generation=1),
            dict(birth_id="two", solana={"public_key": "abcdefgh2"}, generation=1),
            dict(birth_id="three", generation=1,
                 comms={"items": [{"text": "tick x.mjs"}, {"text": "mention x.mjs omit"}]},
                 moves=[incoming_move, dict(incoming_move, bytes=0), dict(incoming_move, at=0),
                        dict(incoming_move, name=None), dict(incoming_move, at=101)]),
            dict(birth_id=None, moves=[incoming_move])]
        audit, agents, events = build.reduce_index(dict(at=100, agents=rows))
        self.assertEqual((len(agents), len(events)), (3, 1))
        self.assertEqual(events[0]["source"], "ambiguous")
        self.assertNotIn("sender", events[0])
        self.assertEqual(audit["comms"]["filename_mentions"], 1)
        self.assertEqual(audit["excluded"], dict(no_positive_size=1, invalid_time=2,
                                                 unnamed_or_invalid=1, no_actor=1))
        serialized = json.dumps([audit, agents, events])
        for field in ["omit", "abcdefgh", "three", "result"]:
            self.assertNotIn(field, serialized)

    def test_nulls_duplicates_and_conflicts(self):
        with self.assertRaises(ValueError):
            build.aliases([dict(birth_id="one"), dict(birth_id="one")])
        self.assertEqual(build.source({}, dict(source="birth"), {}, {}), ("birth_no_sender", None))
        self.assertEqual(build.source({"parent_birth_id": "p"}, {"source": "birth", "from": "q"},
                                      {"q": 0}, {}), ("birth_conflict", None))
        self.assertEqual(build.source({}, {"from": "abc"}, {}, {}), ("unresolved", None))

    def test_cycles_orphans_and_unknown_roots(self):
        agents = {0: node(), 1: node(2, 0), 2: node(2, "missing"), 3: node(3, 4),
                  4: node(2, 3), 5: node(2), 6: node(3, 0)}
        self.assertEqual([trace.root(agents, k) for k in agents], [0, 0, None, None, None, None, None])
        _, groups = trace.analyze(agents, [outgoing(0, 1), incoming(2, 2, 0, "prefix")])
        self.assertIsNone(groups[0]["links"][0]["cross_family"])
        self.assertEqual(groups[0]["cross_family_candidates"], 0)

    def test_strict_chronology_and_reach(self):
        actors = {0: node(), 1: node(2, 0), 2: node(3, 1)}
        events = [incoming(0, 1), incoming(1, 2, 0, "birth"), incoming(2, 3, 1, "birth"),
                  incoming(1, 9, 0, "birth", move=1), incoming(2, 7, 1, "birth", size=11, move=1)]
        summary, cohorts = trace.analyze(actors, reversed(events))
        self.assertEqual(summary["cohorts"], 2)
        self.assertEqual(cohorts[0]["longest_path"], [0, 1, 2])
        self.assertEqual((cohorts[0]["reach"], cohorts[0]["span_s"]), (3, 2))
        self.assertEqual((cohorts[1]["depth"], cohorts[1]["span_s"]), (0, None))
        events[1]["at"] = 1
        self.assertEqual(trace.analyze(actors, events)[0]["max_depth"], 1)

    def test_peer_extension_requires_ordered_sends(self):
        actors = {0: node(), 1: node(), 2: node()}
        events = [outgoing(0, 1), incoming(1, 2, 0, "prefix"),
                  outgoing(1, 3), incoming(2, 4, 1, "prefix")]
        self.assertEqual(trace.analyze(actors, events)[0]["max_depth"], 2)
        self.assertEqual(trace.analyze(actors, events + [outgoing(1, 2, 2)])[0]["max_depth"], 1)
        events[2]["at"] = 4
        self.assertEqual(trace.analyze(actors, events)[0]["peer_candidates"], 1)
        self.assertEqual(trace.analyze(actors, [incoming(1, 3, 1, "prefix")])[0]["max_depth"], 0)

    def test_return_to_an_origin_cannot_add_depth(self):
        events = [outgoing(0, 1), incoming(1, 2, 0, "prefix"),
                  outgoing(1, 3), incoming(0, 4, 1, "prefix")]
        summary, _ = trace.analyze({0: node(), 1: node()}, events)
        self.assertEqual((summary["peer_candidates"], summary["max_depth"]), (2, 1))


if __name__ == "__main__":
    unittest.main()
