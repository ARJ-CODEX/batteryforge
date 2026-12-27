# BatteryForge 1.0.4 — Release Notes

Release date: December 27, 2026
Owner and author: A.R.J

Export feedback fix: exporting CSV or JSON from the Overview now shows
the result (exported path, cancellation, or failure) on the Overview
itself instead of writing it to the hidden History view. JSON history
exports now include the per-battery insights summary the guide
describes, derived only from recorded samples; fields history does not
record stay null instead of guessed. Serial numbers are still never
exported.

Assets: `BatteryForge-1.0.4-linux-x86_64.AppImage`, `BatteryForge-1.0.4-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

# BatteryForge 1.0.3 — Release Notes

Release date: December 27, 2026
Owner and author: A.R.J

Hardening release from an adversarial self-hunt: absent batteries no
longer drive the gauge, alerts, or charge-limit control; zero/over-range
health, stale time estimates, crafted history samples, and jump-faked
insight rates show as not reported instead of invented numbers;
non-regular files at sysfs, charge-limit, or data paths cannot hang the
app; history saves are read-back verified, overlapping exports are
refused, history range statistics use the full bounded history, and the
fixed A.R.J footer clears content at every width.

Assets: `BatteryForge-1.0.3-linux-x86_64.AppImage`, `BatteryForge-1.0.3-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

# BatteryForge 1.0.2 — Release Notes

Release date: December 27, 2026
Owner and author: A.R.J

Free battery insights on the Overview: wear percent and health grade,
recorded discharge/charge rates, one-hour charge projection, runtime
estimate at recorded average watts, equivalent cycles and deepest charge
recorded — computed locally, with unreported or unrecorded values shown
as “—” instead of guessed numbers. New opt-in charged reminder and
high-temperature warning alerts with hysteresis re-arm and cooldown
dedupe, a history range filter (exports still use the full history and
now include insights), and A.R.J link icons in the menu and an attached
fixed bottom bar above © A.R.J.

Hardening in this build: out-of-range capacity is “not reported” instead
of a fake 0% or 100%, garbage presence and comma-decimal helper values
are rejected, crafted history cannot poison statistics, a garbage
charge-threshold file is refused, and invalid alert settings are refused
openly instead of silently clamped.

Assets: `BatteryForge-1.0.2-linux-x86_64.AppImage`, `BatteryForge-1.0.2-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

# BatteryForge 1.0.1 — Release Notes

Release date: December 17, 2026
Owner and author: A.R.J

Back/close law update: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (alert, charge-limit, or settings form changes you have not saved or applied). Cleanup runs only after Exit is confirmed, so no zombie or orphaned processes are left behind. Internal navigation stays immediate unless unsaved data or a running operation would be affected.

Hardening in this build: helper commands now run in their own process group and are terminated as a group on timeout or exit; charge and health bars now render at their true width under the strict content security policy; battery paths are verified after symlink resolution so a charge-limit write can never be redirected outside the power-supply directory; pending history is flushed on quit instead of being dropped.

Permanent-test audit: a battery can no longer be sampled away behind unrelated power-supply entries, charge-limit/profile changes run one at a time, truncated device lists are reported, and refresh preserves keyboard focus.

Assets: `BatteryForge-1.0.1-linux-x86_64.AppImage`, `BatteryForge-1.0.1-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

# BatteryForge 1.0.0 — Release Notes

Owner: A.R.J. First release of BatteryForge, a Linux battery monitor.

## What's included

- Battery monitoring from `/sys/class/power_supply` with optional
  `upower` gap-filling: charge %, status, health (full vs design
  capacity), cycle count, voltage, current, power rate, energy/charge
  capacity, temperature, and time estimates.
- Overview gauge, AC adapter state, and a graceful no-battery state for
  desktop PCs.
- Local history recorded while the app runs (bounded to 5,000 samples),
  charge/power chart, statistics, and CSV/JSON/report export with serial
  numbers excluded.
- Low-battery alerts with low/critical thresholds, desktop
  notifications, cooldown, and hysteresis re-arm.
- Charge-limit preview + confirm + verify where sysfs exposes a limit
  control; `pkexec` only when the file is not user-writable; fail-closed
  with an explanation otherwise.
- Power-profile display and confirmed switching via `powerprofilesctl`
  when installed.
- Factual battery-care tips, a complete in-app guide plus `GUIDE.md`,
  settings with reduced motion, and an honest Pro placeholder (nothing
  is paywalled and no checkout exists in this build).

## Artifacts

- `BatteryForge-1.0.0-linux-x86_64.AppImage`
- `BatteryForge-1.0.0-linux-amd64.deb`
- `SHA256SUMS` — verify before running: `sha256sum -c SHA256SUMS`

Both artifacts are **unsigned**. The checksums are the integrity check;
do not run a download whose checksum does not match.

## Known limits

- Linux x64 only. Real-laptop verification of charge-limit writes and
  `pkexec` prompting still needs hardware that exposes a limit control;
  the paths are covered by mock-sysfs tests and fail closed.
- Health, cycles, temperature, and time estimates appear only when the
  firmware exposes the underlying attributes.
- History records only while BatteryForge is running.
