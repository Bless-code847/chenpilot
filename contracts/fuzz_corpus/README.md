# Retained Fuzz Corpus

Each `*.jsonl` file in this directory retains minimized differential-fuzz
divergences for one Soroban contract package. Files are named after the cargo
package (`core_vault.jsonl`, `fee_distribution.jsonl`, ...).

## Record format

One JSON object per line:

```json
{"version":1,"contract":"core_vault","seed":123456789,"steps":25,"failing_step":7,"divergence":"Value mismatch: ...","minimized_ops":["Deposit { user_idx: 0, amount: 100 }"]}
```

- `seed` / `steps` — replay inputs. `FUZZ_SEED=<seed> FUZZ_STEPS=<steps>`
  deterministically reproduces the campaign prefix that diverged.
- `failing_step` — 1-based step at which the divergence was detected.
- `minimized_ops` — delta-debugged minimal operation sequence (diagnostic;
  replay uses the seed, not this list).

## Semantics

- The fuzz engine **appends** a record whenever a campaign detects a
  divergence or invariant violation, immediately before the test panics.
- A retained case is a **regression gate**: `scripts/replay-fuzz-corpus.mjs`
  replays every record in CI. While the underlying bug exists the replay
  fails; once fixed, the case keeps passing forever as coverage.
- Do **not** delete records to make CI green — fix the contract or, if the
  record is genuinely obsolete (e.g. the operation no longer exists), remove
  it in the same PR that removes the code path, with justification.

## Replaying locally

```sh
node scripts/replay-fuzz-corpus.mjs            # replay everything
node scripts/replay-fuzz-corpus.mjs --list     # show retained cases only
FUZZ_SEED=<seed> FUZZ_STEPS=<steps> \
  cargo test --manifest-path contracts/Cargo.toml -p <package> test_diff_fuzz
```
