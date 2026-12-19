# Release Evidence Requirements — Soroban Contract Changes

This document defines the **minimum evidence** that must exist before any
change to `contracts/**` is released (merged to a release branch, tagged, or
deployed). It exists so that "the tests passed" is never the whole story:
every release must carry proof across correctness, storage safety, artifact
integrity, and security review.

If a required item cannot be produced, the change is **not released** — it
stays on a branch with the gap documented in the PR.

---

## 1. Change Classification

Classify the change first; it determines which evidence tiers apply.

| Class | Examples | Evidence tier |
|---|---|---|
| **T0 — Docs/tests only** | README, test-only changes, fuzz corpus records | Tier A |
| **T1 — Logic change, no storage/ABI change** | Internal arithmetic, event payloads, error codes | Tier A + B |
| **T2 — Storage layout or ABI change** | New/removed/renamed storage keys, new or changed contract entrypoints, signature changes | Tier A + B + C |
| **T3 — Value-bearing / auth / upgrade change** | Anything touching funds flow, allowances, auth checks, `__constructor`, upgrade paths | All tiers + D |

When in doubt, classify **up**.

---

## 2. Tier A — Correctness Evidence (always required)

- [ ] `cargo test --manifest-path contracts/Cargo.toml --workspace` green on
      the release commit (release-gates `contract-health` job).
- [ ] `cargo test -p protocol_conservation` green (release-gates
      `contract-conservation` job) for T1+ changes.
- [ ] Per-contract suites green: unit (`test.rs`), invariants
      (`test_invariants.rs`/`test_property.rs` where present), pause/nonce/
      role tests where present.
- [ ] **Differential fuzz**: bounded campaign clean
      (`FUZZ_MODE` unset → bounded defaults) for every touched contract.
- [ ] **Retained fuzz corpus replay clean**:
      `node scripts/replay-fuzz-corpus.mjs` exits 0. Any retained case that
      still diverges blocks release until fixed.
- [ ] For T2/T3: extended nightly campaign
      (`nightly-fuzz.yml`, `FUZZ_MODE=extended`) completed **after** the
      final code state with zero divergences; attach the run link.

## 3. Tier B — Storage & Migration Evidence (T1+ when storage touched; always for T2/T3)

- [ ] `contract-storage-budget` workflow green; budget report artifact
      attached to the release record (0 violations, or every waiver
      explicitly justified).
- [ ] `contract-storage-safety` workflow green: proposed vs baseline schema
      diff reviewed; `check-storage-compat.ts` and `simulate-upgrade.ts`
      pass for existing deployments.
- [ ] Storage layout changes carry a **migration** in
      `contracts/migrations/` with a registry entry
      (`registry.json`) and a rollback note.
- [ ] `STORAGE_MAPS.md` / per-contract `audit/storage.md` updated to match
      the extracted schema.

## 4. Tier C — Artifact & Interface Evidence (T2+)

- [ ] `check-contract-reproducibility.mjs` green: two clean release builds
      produce identical normalized WASM.
- [ ] **WASM resource gate** green: per-contract WASM size and exported
      entrypoint set show no regression beyond budget
      (`contract-wasm-budget` workflow).
- [ ] Release manifest validated via `scripts/validate-release-manifest.ts`
      and `scripts/manifest-cli.ts`: contract id, `--wasm-hash` (SHA-256 of
      the deployed WASM), and `--interface-version` recorded.
- [ ] ABI/entrypoint diff reviewed: added/removed/renamed exported functions
      listed explicitly in the PR (clients depend on them).

## 5. Tier D — Security Evidence (T3, and any auth surface change)

- [ ] `THREAT_MODELS.md` and the contract's `audit/threat_model.md` updated
      for any new attack surface; new threats have mitigations or are
      accepted-risk documented.
- [ ] `AUTHORIZATION_MATRICES.md` / `audit/authorization.md` updated for any
      auth, role, or allowance change.
- [ ] `INVARIANTS.md` updated; new invariants have executable tests.
- [ ] `AUDIT_STATUS.md` reflects the current audit state of the contract.
- [ ] Independent review sign-off recorded (reviewer name + date) for T3.

---

## 6. Release Record (the evidence bundle)

Every release PR must contain a **Release Evidence** section:

```markdown
## Release Evidence
- Commit: <sha>
- Classification: T1 / T2 / T3
- CI: <links to contract-health, storage-budget, storage-safety,
       wasm-budget, nightly-fuzz runs>
- Fuzz: bounded campaign clean; retained corpus replay clean;
        extended campaign <run link> (T2/T3 only)
- Storage: budget report <artifact link>; schema diff reviewed by <who>
- Artifacts: wasm hashes per contract <table or manifest link>
- Security: threat model / authz matrix / invariants updated? y/n
- Audit status: <reference>
- Reviewer sign-off: <name, date> (T3 required)
```

---

## 7. Enforcement Map

| Evidence | Enforced by |
|---|---|
| Tier A tests | `.github/workflows/release-gates.yml` (`contract-health`) |
| Fuzz corpus replay | `scripts/replay-fuzz-corpus.mjs` in `release-gates.yml` + `nightly-fuzz.yml` |
| Extended fuzz | `.github/workflows/nightly-fuzz.yml` |
| Tier B storage | `contract-storage-budget.yml`, `contract-storage-safety.yml` |
| Tier C artifacts | `release-gates.yml` (`check-contract-reproducibility`), `contract-wasm-budget.yml`, `scripts/validate-release-manifest.ts` |
| Tier D security | This document + PR review; `AUDIT_STATUS.md` |
