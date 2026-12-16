# Lessons — BatteryForge

Owner: A.R.J. Mistakes found while building and testing, with their
fixes, recorded so they are not repeated.

## 1. `upower` keys contain spaces

The first `parseUpower` regex only allowed `[a-z0-9-]` keys, so
`time to empty: 2.4 hours` never matched and the upower time estimate
was silently null. The unit test with a realistic upower fixture caught
it. Fix: allow spaces in keys. Lesson: parser fixtures must include the
awkward real keys, not just the tidy ones.

## 2. Timestamp 0 is not a sentinel

Alert state used `lastNotifiedAt: 0` for “never notified”, but the
hysteresis test starts its clock at 0, so the first real notification
also stored 0 and the next evaluation notified again — exactly the spam
the cooldown exists to prevent. Fix: `null` means never notified.
Lesson: sentinels must live outside the value domain; 0 is a valid
timestamp.

## 3. History statistics were the hot path, not parsing

The Rust benchmark's first run showed JavaScript history statistics at
22.9 ms for the 5,000-sample bound under load: `historyStats`
revalidated every sample and built three intermediate arrays, and it
runs on every refresh. A single-pass rewrite with identical validation
semantics measured 2.0 ms under the same load and also made the Rust
helper unnecessary at every size (see `docs/RUST_ASSESSMENT.md`).
Lesson: benchmark before optimising, and measure the code that runs
per-refresh, not just the parsers.

## 4. Revalidating the whole history on every append is quadratic

`appendHistory` validated and sorted all 5,000 samples per append; the
bounded-history test (6,000 appends) took seconds. Fix: arrays returned
by `appendHistory` are marked validated in a `WeakSet` and only the new
sample is checked, with a sort only when timestamps arrive out of
order. External data (the history file) is still fully validated on
load. Lesson: incremental structures should not pay full-rebuild cost
per increment.

## 5. Rendering hidden views wastes the frame budget

The first renderer re-rendered all eight views and painted both charts
on every refresh, including views the user was not looking at, and it
rebuilt the Alerts form controls under the user's hands. Fix: render
only the visible view on refresh, render other views on navigation,
and paint only the visible canvas. Lesson: in a polling UI, refresh
cost must be proportional to what is on screen.

## 6. Frame-budget tests measure the machine, not just the app

Under parallel-build load (load average above 20 on 4 cores), idle
frame p95 alone exceeded 80 ms and the view-switch check failed at
433–500 ms despite the render optimisation in lesson 5. Fix: best-of-3
runs for both idle and switching, with every run logged, which still
catches real jank while discounting scheduler starvation. Lesson:
report the machine load alongside any frame timing, and never tune
the app to a number the idle baseline already violates.

## 7. Simulation step counts must be counted, not remembered

The simulation asserted 15 history samples for a 14-step
charge/discharge script, failing three export checks that were
actually correct. Fix: count the steps in the script (90→8% discharge,
8→100% charge is 14 samples) and assert that. Lesson: when a test and
the code disagree, recount the fixture before touching the code.

## 8. Environment limits are product behaviour, not test failures

The build container has no battery (`/sys/class/power_supply` is
empty), no `upower`, and no `powerprofilesctl`. Those are exactly the
states a desktop user hits, so they are designed, rendered, and tested
as first-class paths (mock sysfs fixtures cover the laptop states),
rather than treated as missing test infrastructure. Lesson: the
“unavailable” state is a feature with its own UI copy and tests.
