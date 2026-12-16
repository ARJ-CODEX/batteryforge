# Rust Assessment — BatteryForge

Owner: A.R.J. Rule: Rust only where a measured benefit exists, with a
safe fallback.

## Hot path assessed

History statistics: count, min/max/average percent, and average
discharge watts over the recorded sample history. This is the largest
data set BatteryForge processes — the history is bounded to 5,000
samples, statistics recompute on every refresh, and export serialises
the same rows. The other paths are not hot: a sysfs snapshot reads at
most 32 supply directories with a fixed attribute allowlist (a few
dozen small files), alert evaluation is O(batteries), and chart drawing
is bounded by the 1,000 samples sent to the renderer.

## Measurement

`cargo build --release --manifest-path rust/Cargo.toml`, then
`node tools/bench.mjs`. Identical input for both implementations,
identical output required (the benchmark fails on any mismatch). Rust
timing includes process spawn and stdin transfer, because that is how a
helper would actually be used. The build machine was under heavy shared
load from parallel builds, so absolute times are pessimistic; the
comparison is what matters.

| Workload | JavaScript | Rust helper (incl. spawn) | Speedup |
|---|---|---|---|
| Typical session, 500 samples | 0.922 ms | 18.479 ms | 0.05x |
| Full bounded history, 5,000 samples (app maximum) | 2.038 ms | 22.665 ms | 0.09x |
| Synthetic beyond cap, 100,000 samples (never occurs) | 49.840 ms | 151.385 ms | 0.33x |

The first benchmark run exposed a real JavaScript inefficiency:
`historyStats` revalidated every sample and built intermediate arrays
(22.9 ms at 5,000 samples under load). Rewriting it as a single pass
with identical validation semantics cut that to 2.0 ms under the same
load, which is the shipped implementation.

## Decision

Defer Rust; do not ship a helper. Process spawn alone costs more than
the entire JavaScript computation at every realistic size, and after
the single-pass optimisation JavaScript also wins on the synthetic
100,000-sample workload that the 5,000-sample bound makes impossible
in the app. The benchmark source is kept in `rust/` so the decision can
be re-measured if the history bound or refresh model changes. Revisit
if a future feature processes sustained high-volume telemetry (for
example per-second logging over months), where a long-lived Rust
process could amortise spawn cost.
