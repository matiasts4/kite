---
name: benchmark-checklist
description: "Trigger: benchmark, speedup, perf regression, latency, throughput. Vet performance numbers for limiter, tuning, errors, and repeatability."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load before reporting, comparing, or acting on any performance metric—speedup, latency, throughput, memory, token reduction, or regression (e.g., `kite-ctx`, terminal VT, Rust backend, or React rendering).

## Hard Rules

- **Write the exact claim first**: state the sentence you intend to ship (metric, percentile, workload) before running measurements; every check below tests that sentence.
- **No untested speedup claims**: never report a winner or speedup without verifying all 7 checks below on actual runs:
  1. **Limiter**: name what bounds the number (profile in a separate non-reported run; verify the load generator is not the bottleneck).
  2. **Tuning**: compare production/release builds (`cargo build --release`, production flags, matching cache warmth and dataset)—never debug vs release or untuned defaults.
  3. **Physical / arithmetic limits**: sanity-check against Amdahl's law and hardware bandwidth (removing a 10% stage yields at most ~11% total speedup; exceeding it means you measured a cache, no-op, or bug).
  4. **Error count**: count failures, retries, and verify output correctness ("rejections are often fast").
  5. **Repeatability**: run >= 5 alternating trials (`A, B, A, B, ...`) to neutralize warmup/drift; report median and min–max range. A delta smaller than run-to-run variance is `no measurable difference`.
  6. **End-to-end relevance**: pair any micro-benchmark with its share of the real user-visible path.
  7. **Work actually ran**: confirm the timed region executed real I/O, awaited promises, consumed lazy results, and avoided dead-code elimination.
- **Honest inconclusive verdicts**: if you cannot name the limiter, ran untuned, or skipped checks 4 or 7, report `inconclusive` and name the exact gap.

## Decision Gates

| Situation | Action |
|---|---|
| Quick ballpark explicitly requested | 1 run is allowed; still verify checks 4 (errors) and 7 (work ran), and label it single-run ballpark. |
| Choosing between implementations or reporting PR perf | Full 7-check protocol with >= 5 alternating `A/B` runs; never treat a choice as a ballpark. |
| Machine busy with background load | Stop noisy processes or interleave `A/B` runs and disclose host load in the report. |
| Cloud sandbox without native Rust release build | Run JS/TS checks if deterministic; mark native Rust/desktop perf `[NEEDS LOCAL VERIFICATION]`. |

## Execution Steps

1. Write the exact target claim and read the measurement harness to confirm what it times, counts, and ignores.
2. Check host load/cores and confirm release/production configuration on both sides.
3. Run >= 5 alternating `A, B` trials capturing outputs, timings, and error counts.
4. Profile separately to identify the active limiter and perform the arithmetic/end-to-end sanity check.
5. Emit verdict (`faster`, `slower`, `no measurable difference`, or `inconclusive`) with median, range, run count, and limiter.

## Output Contract

Return: **Verdict**, **Primary metric** (before -> after median, unit, run count, range), **Limiter**, **Checks 1–7 status** (noting any gap), and exact command/harness path.

## References

- [../odd-workflow/SKILL.md](../odd-workflow/SKILL.md) — Recording observed verification evidence in ODD logs.
