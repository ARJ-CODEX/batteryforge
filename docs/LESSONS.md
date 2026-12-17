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

## Back/close law (2026-12-17, 1.0.1)

- Root window close previously exited silently. The main process now intercepts `close` (`preventDefault`), asks the renderer for unsaved/running state via `window.__arjCloseState()`, merges main-process state, and shows a native Stay/Exit dialog with Stay as default/cancel. At-risk state for BatteryForge: alert, charge-limit, or settings form changes you have not saved or applied.
- Cleanup (child processes, timers, auto-revert/restore where applicable) runs only after Exit is confirmed; a second close attempt while the dialog is open is ignored, and a renderer that does not answer within 1.5 s still gets the plain Stay/Exit prompt.
- Lesson: never let `before-quit` cleanup double as the exit prompt — by then the window is already gone and the user had no choice. Prompt first, clean up second.

## Similar-bugs audit (2026-12-17, GameBoostForge MiniMax patterns)

- Spawn wrapper: the `execFile` callback only fires when the stdio pipes
  close, so a grandchild inheriting the pipes could hang upower /
  powerprofilesctl / pkexec calls after the tool exited, and quit only
  sent SIGTERM to direct children. Fix: `spawn` detached in its own
  process group, settle on `exit` with a short drain grace, terminate
  the whole group (SIGTERM, SIGKILL, hard settle) on timeout, SIGKILL
  the group on quit, and reap leftover group members on exit. Real
  grandchild-pipe, stubborn-timeout, kill-all, and stdin tests added.
- CSP bars: charge/health/limit and battery-list bars used inline width
  styles in markup, which `style-src 'self'` blocks, so every bar
  rendered full width. Fix: `data-bar-pct` plus CSSOM width after
  render; the CSP was not weakened. A computed-width check (31% bar)
  was added to the UI smoke.
- Path guard: the charge-limit check was lexical (`path.resolve` prefix)
  only, so a symlinked battery directory or threshold file could
  redirect reads and the (possibly pkexec) write outside the supply
  root, e.g. into `/proc`. Fix: `realpath` containment for the supply
  directory and for every attribute file, with the one legitimate
  exception that real sysfs entries resolve under `/sys`. Symlink and
  traversal tests added; the outside file is asserted unchanged.
- Deferred history save: its timer was `unref()`'d and `before-quit`
  cleared it without saving, silently dropping up to 1.5 s of history
  when quit bypassed the close guard. Fix: no `unref()`, and
  `before-quit` flushes synchronously. Atomic writes also moved to a
  unique tmp name opened with `wx` so a planted symlink cannot
  redirect them.
- Checked and absent: no crash-recovery journal exists to overwrite
  (charge-limit/profile changes are previewed, confirmed, and read back
  in full for the single target); no auto-restore/revert timer; no
  renderer-supplied export path (dialog-only, kind is an enum).

- **Overflow audit 2026-12-17:** `#gaugeName` is a centred flex item sized to max-content, so a long battery model name extended past both viewport edges at 1024/1280px (invisible to a scrollWidth-only check); `.kv span` adapter names also lacked `overflow-wrap`. Fix: appended overflow guard to
  `style.css` (`overflow-wrap:anywhere` on headings/card values/muted text/kv
  labels, `word-break:normal` on card values, wrapping pills, `min-width:0`
  / `min-width:min(220px,100%)` on flex/grid children, `max-width:100%` on
  gauge name/media/controls). Regression: `tools/ui-smoke.js` now audits every
  view at 800x600, 1024x768 and 1280x800 at default root font and root
  font-size 22px with hostile long unbroken names/numbers in
  `tools/ui-stub-preload.js`, asserting document scrollWidth, visible element
  bounding boxes inside the viewport, text containers not overflowing
  (ellipsis/scroll wrappers allowed), and big numbers/gauges inside their
  cards; failures save screenshots to
  `~/workspace/desktop-overflow-audit-2026-12-17-shots/<app>/`. Also: xvfb
  `setSize` races (renderer briefly at innerWidth 0) caused false overflow
  failures; the smoke now polls `innerWidth` before measuring.

- **Permanent-test audit group D 2026-12-17:** power-supply entries were
  capped at 32 before filtering, so a battery behind unrelated entries
  could be sampled away silently; charge-limit and profile changes had no
  shared claim; periodic refresh rebuilt the visible view under keyboard
  focus. Fix: filter-before-cap + truncated/total (sysfs and upower),
  shared claim, signature-guarded refresh with focus restore by id.
  Read-back already existed. Regression: `tests/permanent-audit.test.mjs`.
  Real battery/charge-limit/pkexec hardware paths untested.
