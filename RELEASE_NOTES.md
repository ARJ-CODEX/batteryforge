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
