//! Multi-ecosystem test/verification command detection, chain exit-status analysis, and runner output verdicts.

use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::loop_guard::shell_edits::strip_heredocs;

/// How a command's exit code relates to the test runner(s) inside it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TestExitStatus {
    /// All test invocations determine the command's exit status directly.
    Own,
    /// All test invocations have their exit status masked (e.g. `cargo test | tail -n 5` or `|| true`).
    Hidden,
    /// Some test invocations expose their exit status and others are masked.
    Mixed,
}

fn verify_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?ix)
            (?:^|\s|[;&|])
            (?:
                cargo\s+(?:test|nextest(?:\s+run)?)
              | (?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?:\s|$)
              | (?:npx|pnpm(?:\s+exec)?|yarn|bunx)?\s*(?:vitest|jest|mocha)\b
              | (?:npx|pnpm(?:\s+exec)?|yarn|bunx)?\s*playwright\s+test\b
              | deno\s+test\b
              | node\s+.*--test\b
              | (?:(?:uv|poetry|conda|pixi)\s+run(?:\s+[^\s;&|]+)*\s+)?(?:(?:python\d*(?:\.\d+)?|py\s+-\d+(?:\.\d+)?)\s+-m\s+)?(?:pytest|unittest)\b
              | (?:(?:uv|poetry|conda|pixi)\s+run(?:\s+[^\s;&|]+)*\s+)?(?:tox|nox|hatch\s+test|coverage\s+run)\b
              | (?:(?:python\d*(?:\.\d+)?|py\s+-\d+(?:\.\d+)?)\s+)?(?:[^\s]*[/\\])?(?:manage\.py\s+test|runtests\.py)\b
              | go\s+test\b
              | dotnet\s+test\b
              | (?:mvn|mvnw|\.\/mvnw)\s+.*\btest\b
              | (?:gradle|gradlew|\.\/gradlew)\s+.*\btest\b
              | ctest\b
              | make\s+(?:test|check)\b
              | (?:bundle\s+exec\s+)?rspec\b
              | (?:bin\/|bundle\s+exec\s+)?rails\s+test\b
              | (?:vendor\/bin\/)?phpunit\b
            )
            ",
        )
        .expect("valid VERIFY_RE")
    })
}

fn reject_flags_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|\s)(?:--help|-h|--version|-V|--collect-only|--list(?:-tests)?)(?:\s|$)")
            .expect("valid reject_flags_re")
    })
}

fn jvm_skip_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:-DskipTests\b|-Dmaven\.test\.skip=true\b|-x\s+test\b)")
            .expect("valid jvm_skip_re")
    })
}

/// Return `true` if a single command segment (already split from chains) is a test/verification invocation.
fn is_verify_segment(seg: &str) -> bool {
    let trimmed = seg.trim();
    if trimmed.is_empty() || reject_flags_re().is_match(trimmed) {
        return false;
    }
    if (trimmed.contains("mvn") || trimmed.contains("gradle")) && jvm_skip_re().is_match(trimmed) {
        return false;
    }
    verify_re().is_match(trimmed)
}

/// Return `true` if any segment in `cmd` is a test/verification invocation.
pub fn is_verify_command(cmd: &str) -> bool {
    let stripped = strip_heredocs(cmd);
    split_chain_segments(&stripped)
        .into_iter()
        .any(|(seg, _)| is_verify_segment(&seg))
}

/// Analyze whether test invocations in `cmd` expose their own exit status or have it masked.
pub fn status_of_tests(cmd: &str) -> Option<TestExitStatus> {
    let stripped = strip_heredocs(cmd);
    let segments = split_chain_segments(&stripped);
    let mut own_count = 0usize;
    let mut hidden_count = 0usize;

    for (idx, (seg, op_after)) in segments.iter().enumerate() {
        if !is_verify_segment(seg) {
            continue;
        }
        let masked_by_op = matches!(op_after, Some(ChainOp::Pipe | ChainOp::Semi | ChainOp::Or));
        let masked_by_and_after = matches!(op_after, Some(ChainOp::And))
            && segments
                .get(idx + 1)
                .is_some_and(|(next, _)| next.trim().is_empty());
        if masked_by_op || masked_by_and_after {
            hidden_count += 1;
        } else {
            own_count += 1;
        }
    }

    match (own_count, hidden_count) {
        (0, 0) => None,
        (_, 0) => Some(TestExitStatus::Own),
        (0, _) => Some(TestExitStatus::Hidden),
        (_, _) => Some(TestExitStatus::Mixed),
    }
}

/// Return `true` iff `cmd` runs tests and its exit code directly reflects test success/failure.
pub fn exit_status_covers(cmd: &str) -> bool {
    matches!(status_of_tests(cmd), Some(TestExitStatus::Own))
}

fn dotnet_no_tests_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:No test is available|Total tests:\s*0\b|Passed:\s*0,\s*Skipped:\s*\d+,\s*Total:\s*0\b|Total:\s*0\b)")
            .expect("valid DOTNET_NO_TESTS_RE")
    })
}

fn cargo_fail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"test result:\s*FAILED\.").expect("valid cargo_fail_re"))
}

fn cargo_pass_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"test result:\s*ok\.").expect("valid cargo_pass_re"))
}

fn pytest_fail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?m)=+.*\b\d+\s+(?:failed|errors?)\b.*=+$").expect("valid pytest_fail_re")
    })
}

fn pytest_pass_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?m)=+\s*\d+\s+passed(?:\s+in\s+[^=]+)?\s*=+$").expect("valid pytest_pass_re")
    })
}

fn js_fail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?m)(?:^\s*Tests:\s+.*\b\d+\s+failed\b|^\s*FAIL\s+\S+|^\s*×\s+)").expect("valid js_fail_re")
    })
}

fn js_pass_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?m)^\s*Tests:\s+(?:.*\b\d+\s+passed\b|\d+\s+passed\b)").expect("valid js_pass_re")
    })
}

fn go_fail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)(?:^---\s+FAIL:|^FAIL\s+\S+|^FAIL$)").expect("valid go_fail_re"))
}

fn go_pass_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)(?:^ok\s+\S+|^PASS$)").expect("valid go_pass_re"))
}

fn dotnet_fail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?im)(?:^\s*Failed!|Failed:\s*[1-9]\d*)").expect("valid dotnet_fail_re")
    })
}

fn dotnet_pass_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?im)(?:^\s*Passed!.*Passed:\s*[1-9]\d*|Total tests:\s*[1-9]\d*[\s\S]*Passed:\s*[1-9]\d*)")
            .expect("valid dotnet_pass_re")
    })
}

fn generic_fail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?m)(?:panicked at|AssertionError|FAILURES!|\bTests run:\s*\d+,\s*Failures:\s*[1-9]\d*|\bErrors:\s*[1-9]\d*)")
            .expect("valid generic_fail_re")
    })
}

/// Inspect test runner stdout/stderr to determine whether tests failed (`Some(true)`),
/// passed (`Some(false)`), or could not be determined (`None`).
///
/// This catches failures even when a command is piped (e.g. `cargo test | tail -n 5`)
/// and exits with code `0`, and refuses to treat `.NET` zero-tests-ran output as passing.
pub fn runner_verdict(output: &str) -> Option<bool> {
    if output.trim().is_empty() {
        return None;
    }

    // Zero-tests-ran guard for .NET: never treat 0-test runs as passing.
    if dotnet_no_tests_re().is_match(output) {
        if dotnet_fail_re().is_match(output) {
            return Some(true);
        }
        return None;
    }

    if cargo_fail_re().is_match(output)
        || pytest_fail_re().is_match(output)
        || js_fail_re().is_match(output)
        || go_fail_re().is_match(output)
        || dotnet_fail_re().is_match(output)
        || generic_fail_re().is_match(output)
    {
        return Some(true);
    }

    if cargo_pass_re().is_match(output)
        || pytest_pass_re().is_match(output)
        || js_pass_re().is_match(output)
        || go_pass_re().is_match(output)
        || dotnet_pass_re().is_match(output)
    {
        return Some(false);
    }

    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChainOp {
    And,
    Or,
    Pipe,
    Semi,
}

fn split_chain_segments(cmd: &str) -> Vec<(String, Option<ChainOp>)> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escape = false;
    let chars: Vec<char> = cmd.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if escape {
            current.push(ch);
            escape = false;
            i += 1;
            continue;
        }
        if ch == '\\' && quote != Some('\'') {
            current.push(ch);
            escape = true;
            i += 1;
            continue;
        }
        if let Some(q) = quote {
            current.push(ch);
            if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            current.push(ch);
            i += 1;
            continue;
        }

        if ch == '&' && chars.get(i + 1) == Some(&'&') {
            out.push((std::mem::take(&mut current), Some(ChainOp::And)));
            i += 2;
            continue;
        }
        if ch == '|' && chars.get(i + 1) == Some(&'|') {
            out.push((std::mem::take(&mut current), Some(ChainOp::Or)));
            i += 2;
            continue;
        }
        if ch == '|' {
            out.push((std::mem::take(&mut current), Some(ChainOp::Pipe)));
            i += 1;
            continue;
        }
        if ch == ';' || ch == '\n' {
            out.push((std::mem::take(&mut current), Some(ChainOp::Semi)));
            i += 1;
            continue;
        }
        current.push(ch);
        i += 1;
    }

    if !current.trim().is_empty() || out.is_empty() {
        out.push((current, None));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_multi_ecosystem_verify_commands_and_rejects_listings() {
        assert!(is_verify_command("cargo test --package kite-ctx"));
        assert!(is_verify_command("cargo nextest run"));
        assert!(is_verify_command("pnpm test"));
        assert!(is_verify_command("npx vitest run src/App.test.tsx"));
        assert!(is_verify_command("uv run pytest -q"));
        assert!(is_verify_command("py -3 -m unittest discover"));
        assert!(is_verify_command("go test ./..."));
        assert!(is_verify_command("dotnet test --no-build"));
        assert!(is_verify_command("mvn test"));
        assert!(is_verify_command("./gradlew test"));
        assert!(is_verify_command("bundle exec rspec"));

        assert!(!is_verify_command("pytest --collect-only"));
        assert!(!is_verify_command("cargo test -- --list"));
        assert!(!is_verify_command("vitest --help"));
        assert!(!is_verify_command("mvn test -DskipTests"));
        assert!(!is_verify_command("./gradlew test -x test"));
    }

    #[test]
    fn piped_tests_report_hidden_exit_status_and_runner_verdict_catches_failure() {
        assert_eq!(status_of_tests("cargo test"), Some(TestExitStatus::Own));
        assert!(exit_status_covers("cd sub && cargo test"));
        assert_eq!(
            status_of_tests("cargo test | tail -n 5"),
            Some(TestExitStatus::Hidden)
        );
        assert!(!exit_status_covers("cargo test | tail -n 5"));
        assert_eq!(
            status_of_tests("cargo test && pytest | head -n 10"),
            Some(TestExitStatus::Mixed)
        );

        let piped_output = "test result: FAILED. 1 passed; 2 failed; 0 ignored";
        assert_eq!(runner_verdict(piped_output), Some(true));
        assert_eq!(
            runner_verdict("test result: ok. 12 passed; 0 failed; 0 ignored"),
            Some(false)
        );
    }

    #[test]
    fn dotnet_zero_tests_ran_is_not_treated_as_passed() {
        let zero_tests = "No test is available in bin/Debug/net8.0/App.Tests.dll. Make sure that test discoverer & executors are registered.";
        assert_eq!(runner_verdict(zero_tests), None);

        let zero_summary = "Passed!  - Failed:     0, Passed:     0, Skipped:     0, Total:     0";
        assert_eq!(runner_verdict(zero_summary), None);

        let real_pass = "Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     4";
        assert_eq!(runner_verdict(real_pass), Some(false));

        let real_fail = "Failed!  - Failed:     1, Passed:     3, Skipped:     0, Total:     4";
        assert_eq!(runner_verdict(real_fail), Some(true));
    }
}
