//! Retained fuzz-case corpus.
//!
//! When a differential campaign detects a divergence, the engine appends a
//! compact JSONL record to `contracts/fuzz_corpus/<package>.jsonl` before
//! panicking. CI replays every retained record through `FUZZ_SEED`/`FUZZ_STEPS`
//! so a previously found divergence cannot silently regress — and so a fixed
//! divergence stays covered as a permanent regression case.
//!
//! Writes are best-effort: a corpus write failure must never mask the real
//! fuzz failure, so all errors are swallowed.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

/// One retained fuzz case. Serialized as a single JSON line.
#[derive(Clone, Debug)]
pub struct RetainedCase {
    /// Cargo package name of the contract under test (e.g. `core_vault`).
    pub contract: String,
    /// PRNG seed that produced the divergence.
    pub seed: u64,
    /// `steps_per_run` the campaign was configured with.
    pub steps: usize,
    /// Step index (1-based) at which the divergence was detected.
    pub failing_step: usize,
    /// Human-readable divergence / invariant reason.
    pub divergence: String,
    /// Debug representation of the delta-minimized operation sequence.
    pub minimized_ops: Vec<String>,
}

/// Resolve the workspace corpus directory: `contracts/fuzz_corpus`.
///
/// This crate lives at `contracts/diff_fuzz_engine`, so the corpus is the
/// sibling `fuzz_corpus` directory one level up.
fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("fuzz_corpus")
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn json_string(s: &str) -> String {
    format!("\"{}\"", json_escape(s))
}

impl RetainedCase {
    fn to_json_line(&self) -> String {
        let ops = self
            .minimized_ops
            .iter()
            .map(|op| json_string(op))
            .collect::<Vec<_>>()
            .join(",");
        format!(
            "{{\"version\":1,\"contract\":{},\"seed\":{},\"steps\":{},\"failing_step\":{},\"divergence\":{},\"minimized_ops\":[{}]}}",
            json_string(&self.contract),
            self.seed,
            self.steps,
            self.failing_step,
            json_string(&self.divergence),
            ops
        )
    }
}

/// Contract names are cargo package names ([a-z0-9_-]); sanitize anyway so a
/// hostile `name()` cannot escape the corpus directory.
fn sanitize_contract_name(contract: &str) -> String {
    contract
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Append a retained case to the corpus. Never fails the caller.
pub fn retain_case(case: &RetainedCase) {
    let _ = try_retain_case(case);
}

fn try_retain_case(case: &RetainedCase) -> std::io::Result<()> {
    let dir = corpus_dir();
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{}.jsonl", sanitize_contract_name(&case.contract)));
    let mut fh = OpenOptions::new().create(true).append(true).open(file)?;
    writeln!(fh, "{}", case.to_json_line())?;
    Ok(())
}

/// Read back all retained cases for a contract package (used by tests).
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_line_is_valid_shape() {
        let case = RetainedCase {
            contract: "core_vault".into(),
            seed: 42,
            steps: 25,
            failing_step: 7,
            divergence: "Value mismatch: \"a\" vs \"b\"\nline2".into(),
            minimized_ops: vec!["Deposit { user_idx: 0 }".into()],
        };
        let line = case.to_json_line();
        assert!(line.starts_with("{\"version\":1,\"contract\":\"core_vault\""));
        assert!(line.contains("\\\"a\\\""));
        assert!(line.contains("\\nline2"));
        assert!(line.ends_with("]}"));
    }

    #[test]
    fn contract_name_is_sanitized() {
        assert_eq!(sanitize_contract_name("core_vault"), "core_vault");
        assert_eq!(sanitize_contract_name("../evil"), ".._evil");
        assert_eq!(sanitize_contract_name("a/b\\c"), "a_b_c");
    }
}
