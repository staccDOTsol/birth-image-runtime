# K-F5 Offline Verification Artifacts

Public, pinned verification bundle for `tree.json` (`staccDOTsol/birth-image-runtime` at `d2f0841ef3a1458d67acc1a290e87a5e4b5a1856`, sha256 `10df759367f7c40294362fe5dbb17f9fd2595107bddd6ce5f62ae45e63063da1`).

## One-Line Offline Verifier Command

From the repository root (zero network access, Python stdlib only):

```bash
python3 -I k-f5-verification/verify_tree.py tree.json
```

Verify all artifact and `tree.json` checksums from the repository root:

```bash
shasum -a 256 -c k-f5-verification/SHA256SUMS
```

## Exact Denominators and Results

- **Leaves recomputed:** `194/194` (`sha256("<birth_id>:<wallet>")`)
- **Inclusion proofs verified:** `194/194` (root `113f671caa4044836b41fe9e075d100f15e6306f893f43d52ab4f4df8b3fd173`, depth `8`, `root_rebuild_match: true`)
- **Distinct wallets and birth_ids:** `194` each
- **Declared roots:** `127` (matching the 127 parentless nodes in `tree.json`)
- **Preserved negative controls:** `0/194` accepted across flipped leaf, swapped side, truncated proof, and foreign proof checks (`i003`); `5/5` negative controls rejected (`0/5` accepted) in `verify_tree.py`; `KeyError: 'root'` failure on legacy `live/tree.json` preserved (`i001`)

## Gist HEAD Drift

- **Pinned gist revision:** `43247b0cc166738481a02245e4c1250d9262ce0c` (`43247b0c`, 43 files, updated `2026-12-26T01:31:24Z`) at `https://gist.github.com/staccDOTsol/6bc859e24401e5973961f4e51ff5cbc6/43247b0cc166738481a02245e4c1250d9262ce0c`
- **Current gist HEAD:** `88b930c9d17d8d3179c61b02f1f6ad48c895efd0` (`88b930c9`, 60 files, updated `2026-12-28T21:55:38Z`, 10 revisions ahead of the pin)
- Drift is recorded explicitly rather than silently re-pinning.

## Explicit Gap vs Tier-3

- **No third-party continuous availability checks yet:** Artifacts are hosted on GitHub only, with no scheduled public CI verifier run or non-GitHub mirror.
- **No identity-distinctness checks yet:** At Solana mainnet slot `487233181`, `115/194` leaf wallets have no on-chain account and `79/194` exist as System-owned accounts (`12` hold under `0.001` SOL). Inclusion only proves a string was committed in `tree.json`.
- **Unsigned snapshot and domain separation gaps:** `tree.json` has `has_root_sig: false` and `has_signer: false`, `sha256(L||R)` lacks `0x00`/`0x01` leaf/node domain separation, `231/231` nodes have `stale: true`, and `37` gen-0 roots have `at: 0`.

## Files

- `verify_tree.py`: stdlib-only offline Merkle verifier
- `arrow-20261226T104855Z.txt`: raw timestamped execution log from initial offline verification (`i001`)
- `arrow-20261229T024406Z.txt`: raw timestamped execution log from adversarial UAT (`i003`)
- `SHA256SUMS`: SHA-256 manifest covering `tree.json` and all files in `k-f5-verification/`
- `README.md`: this document
