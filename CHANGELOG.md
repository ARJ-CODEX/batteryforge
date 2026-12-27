# Changelog

## 1.0.4 — December 27, 2026

- Overview export feedback is visible: CSV/JSON export from the
  Overview reports the exported path, cancellation, or failure on the
  Overview instead of silently writing to the hidden History message.
- JSON history exports now include the per-battery insights summary
  (wear, health grade, recorded rates, projection, cycles, deepest
  charge) derived only from recorded samples, as the guide states;
  unrecorded fields stay null.

## 1.0.3 — December 27, 2026

- Adversarial self-hunt hardening: an explicitly absent battery
  (`present: 0` / upower `present: no`) no longer drives the gauge,
  insights, alerts, history recording, or charge-limit control, and
  unknown presence/adapter state is shown as not reported instead of a
  fabricated absent/offline.
- Fabricated metrics removed: zero or over-150% health, stale
  opposite-direction kernel time estimates, out-of-range or far-future
  history samples, and insight rates/runtimes faked by a single
  percentage jump or near-zero recorded watts now show as not reported.
- A FIFO/device/directory at a sysfs attribute, charge-limit target, or
  local data file can no longer hang a refresh, a write, or startup;
  history saves are read-back verified like settings and exports,
  overlapping exports are refused instead of racing, the History view
  receives the full bounded history so range statistics stay honest,
  the fixed footer clears content at phone widths too, and an applied
  charge limit no longer leaves a false unsaved-changes warning.

## 1.0.2 — December 27, 2026

- Free battery insights: wear percent and health grade, recorded
  discharge/charge rates, one-hour projection, runtime estimate at
  recorded average watts, equivalent cycles and deepest charge recorded;
  unreported or unrecorded values show as “—”, never guessed.
- Charged reminder (opt-in, at your chosen percent) and high-temperature
  warning alerts, each with hysteresis re-arm and cooldown dedupe.
- History range filter (hour / 6 hours / day / week) for chart, table and
  statistics; exports still use the full recorded history and now include
  insights.
- A.R.J link icons (GitHub, apps home, support) in the menu and in an
  attached fixed bottom bar above © A.R.J; exactly one set is visible.
- Alert settings are validated openly: an empty or out-of-range field is
  refused with an explanation instead of silently clamped.
- Self bug-hunt hardening: empty or implausible sysfs values are shown as
  "not reported" instead of false zeros; system helpers resolve only from
  fixed system directories (root-owned, not writable) with a scrubbed
  environment; settings/history saves are serialized and read-back
  verified, corrupt data files are preserved aside instead of overwritten,
  and exports are atomic with spreadsheet formula-injection protection;
  a failed upower is reported honestly instead of as "available";
  out-of-range capacity is "not reported" instead of a fake 0%/100%,
  garbage `present` and comma-decimal upower rates are rejected, upower
  status fills an Unknown sysfs status, crafted history watts cannot
  poison statistics, and a garbage charge-threshold file is refused.

## 1.0.1 — December 17, 2026

- Back/close law: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (alert, charge-limit, or settings form changes you have not saved or applied). Cleanup runs only after Exit is confirmed, leaving no zombie or orphaned processes.
- Internal navigation stays immediate unless unsaved data or a running operation would be affected.
- Hardening in this build: helper commands now run in their own process group and are terminated as a group on timeout or exit; charge and health bars now render at their true width under the strict content security policy; battery paths are verified after symlink resolution so a charge-limit write can never be redirected outside the power-supply directory; pending history is flushed on quit instead of being dropped.
- Permanent-test audit: a battery can no longer be sampled away behind unrelated power-supply entries, charge-limit/profile changes run one at a time, truncated device lists are reported, and refresh preserves keyboard focus.
- Guide updated in the app and in GUIDE.md. Native Linux AppImage and `.deb` rebuilt, unsigned, with SHA256SUMS.


## 1.0.0

- First release: sysfs/upower battery monitoring, health and
  time estimates, bounded local history with CSV/JSON export,
  low-battery alerts with cooldown and hysteresis, preview-first
  charge-limit control, power-profile switching, tips, in-app guide,
  AppImage and .deb packaging (unsigned, with SHA256SUMS).
