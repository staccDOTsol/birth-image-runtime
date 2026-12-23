# Birth idea trace v1.0.0

**Seven family roots in 179 seconds.** After excluding events earlier than each row's `t0`, seven birth IDs across seven recorded families logged `rent_guard2.mjs` (83 bytes) in the November snapshot. The sender fields for those receipts are unresolved. This measures recurrence of a label and size. The records cannot establish common content, independent invention, or who influenced whom.

Run in this directory with Python 3.9+ and the standard library. The replay reads the included observations offline. It never runs a recorded script, contacts a wallet or starts the runtime.

```sh
python3 -I -B trace.py
```

## What survives the timing check

| Historical snapshot (UTC) | Raw moves | Eligible receipts | Receiving birth IDs | Repeated groups | Multiple roots | Multiple generations | Parent links | Cross-family peer candidates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Nov 4 | 215 | 84 | 38 | 11/21 | 9 | 7 | 6 | 3 |
| Nov 4, excluding events before `t0` | 215 | 54 | 20 | 7/8 | 7 | 6 | 0 | 3 |
| Dec 10 | 1,003 | 312 | 40 | 25/167 | 7 | 6 | 1 | 0 |
| Dec 10, excluding events before `t0` | 1,003 | 40 | 13 | 6/8 | 6 | 5 | 0 | 0 |

Maximum observed depth is **one link**. No group supports a longer chain. The snapshots overlap and include stale rows. Changes in which agents are recorded affect the counts. Do not add snapshots or interpret differences as growth or attrition.

Thirty November and 272 December qualifying receipts precede the reporting row's `t0`. The board can preserve moves from earlier reports. We do not know whether `t0` represents the start of their history. Both views are shown because the parent result depends entirely on those records.

## Follow the records

```sh
python3 -I -B trace.py --snapshot nov --idea rent_guard2.mjs --exclude-before-t0
python3 -I -B trace.py --snapshot nov --idea teaching_1.mjs
python3 -I -B trace.py --snapshot nov --idea answer_bid.mjs
```

Each `row/move` points to `/agents/{row}/moves/{move}` in that snapshot's `live/index.json`, using zero-based offsets. See [the recorded results](evidence.json) for the examples, exclusions and sensitivity counts. [The fixture](observations.jsonl) contains only reduced records and source metadata.

* **Reach and speed.** With all November records, 15 `rent_guard2.mjs` receipts collapse to nine birth IDs, seven roots and two generations over 3,737 seconds. The second distinct receiver appears after 225 seconds. Removing early records also changes the starting observation. The remaining seven first receipts run from 06:50:32 to 06:53:31 UTC.
* **Peer links.** Row 355 sent `teaching_1.mjs` twice. Rows 353 and 354 reported receipts seven seconds apart. The gaps from possible sends were 53 to 74 seconds and 60 to 81 seconds. A separate `teaching_2.mjs` match connects 354 to 357. The two labels stay separate. The snapshot does not authenticate senders or pair receipts with unique sends.
* **Parent links.** Row 183 recorded `answer_bid.mjs` (45 bytes) at `183/0`. Four generation-two children named it as their parent and source at `43/0`, `38/0`, `37/0` and `48/0`, 1,895 to 4,153 seconds later. Two further links involve `rent_guard2.mjs`. All six fail the stricter timing check.
* **Changed labels.** Row `310/3` reports `ran=true` for `rent_guard2.mjs`. Its child records `learned_rent_guard2.mjs` (108 bytes) at `40/2` 1,682 seconds later, before that child's `t0`. An outbound `rent_guard2.hop2.mjs` appears at `40/5` another 64 seconds later. The names suggest a possible relationship. The test preserves this sequence without joining the payloads or counting a second hop.

## Counting rules

1. One group is an exact, case-sensitive script filename and positive inbound byte count. A receipt is an indexed `in` row with a birth ID and valid timestamp. Drop self-receipts where the sender resolves to the receiver. Keep unknown sources for reach. Exclude non-move directions, missing actors, absent names and zero-byte payloads. `out` records provide context only.
2. Reach counts distinct receiving birth IDs. Sort by recorded seconds, agent offset and move offset. Only the first eligible receipt per birth ID contributes to reach, links and timing. Span runs from first to last distinct first receipt. A single receiver has no measured span. No clock synchronization is assumed.
3. A family is the recorded generation-one root reached through complete parent pointers with unit generation increments. Gaps, cycles and inconsistencies are unknown. November has 243 birth IDs but 169 distinct reported public keys. Its 38 receivers have 37 distinct keys, with rows 153 and 183 sharing one. Roots and birth IDs do not measure independent operators.
4. A parent link requires a `source=birth` receipt naming its recorded parent by full ID, a one-generation increase and the parent's strictly earlier receipt of the same group. A peer candidate requires a unique eight-character sender prefix in the snapshot and at least one strictly earlier same-name outbound record from that sender. Outbound sizes are absent. Cross-family candidates require distinct known roots.
5. Depth is the longest time-ordered chain of distinct birth IDs under these rules. Extending a peer chain requires every possible send to follow the sender's receipt. Filenames containing `hop` and counts of generations never supply edges.
6. Embedded communications are audited separately. Excluding blank text and the words `tick`, `alive` or `sealed` leaves 56 November and 271 December rows. None names an included script under the exact token rule. This does not rule out discussion in other words. No messages, full birth IDs, wallet strings, endpoints or script contents are copied into the fixture.

## Verify or reproduce

```sh
shasum -a 256 -c SHA256SUMS
python3 -I -B test_trace.py
python3 -I -B trace.py --check
python3 -I -B trace.py --json > all-groups.json
```

`--check` verifies the fixture digest and regenerates [evidence.json](evidence.json), including the hash of the full JSON replay. `--json` emits every matching group. Totals always refer to the selected snapshot. `--evidence` emits the compact reference JSON. The tests use constructed edge cases separately from archival evidence.

To independently rebuild the fixture from a repository containing both historical objects, run the following in this directory. The SHA-256 pins are in [build_fixture.py](build_fixture.py) and the evidence headers. The raw inputs are the public [November index](https://github.com/staccDOTsol/birth-image-runtime/blob/f1602fce3ed466f9e9eb9d70f000852c8b2ad26f/live/index.json) and [December index](https://github.com/staccDOTsol/birth-image-runtime/blob/d2f0841ef3a1458d67acc1a290e87a5e4b5a1856/live/index.json). The board's [move exporter](https://github.com/staccDOTsol/birth-image-runtime/blob/d2f0841ef3a1458d67acc1a290e87a5e4b5a1856/moves-build.mjs) truncates its output to 500 events. The replay uses the underlying indexes.

```sh
inputs=$(mktemp -d)
git show f1602fce3ed466f9e9eb9d70f000852c8b2ad26f:live/index.json > "$inputs/nov.json"
git show d2f0841ef3a1458d67acc1a290e87a5e4b5a1856:live/index.json > "$inputs/dec.json"
python3 -I -B build_fixture.py "$inputs/nov.json" "$inputs/dec.json" --check
```

The release is isolated from runtime services. The previous source revision is `d2f0841ef3a1458d67acc1a290e87a5e4b5a1856`. To undo a cherry-pick, revert its commit. No database or service rollback is needed.
