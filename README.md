# BatteryForge

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/batteryforge

BatteryForge by A.R.J is a Linux battery monitor for Ubuntu-style desktops:
charge percentage, status, health, cycle count, voltage, power rate, and
time estimates for every battery the system reports, with a local history
chart, CSV/JSON export, low-battery alerts, charge-limit control where the
hardware exposes it, and power-profile switching.

## Features

- **Batteries** from `/sys/class/power_supply`, merged with `upower` data
  when installed (sysfs wins where both exist): charge %, status, health
  (full-charge vs design capacity), cycles, voltage, current, watts,
  energy/charge capacity, temperature, manufacturer/model/technology.
  Fields the firmware does not expose are shown as “not reported”.
- **Overview gauge** with time-remaining / time-until-full estimates and
  AC adapter state. Desktops with no battery get an explicit, graceful
  no-battery state instead of errors.
- **History** recorded locally while the app runs (at most one sample
  every 5 seconds per battery, bounded to the newest 5,000 samples),
  charted as charge % and watts, with min/max/average statistics and
  CSV, JSON, and report export. Serial numbers are never exported.
- **Low-battery alerts** with configurable low/critical thresholds,
  desktop notifications plus an in-app banner, a notification cooldown,
  and hysteresis re-arm so a flickering percentage cannot spam you.
- **Charge limit** where sysfs exposes `charge_control_end_threshold` or
  `charge_stop_threshold`: preview the exact file and method first, then
  confirm. Writable files need no administrator prompt; otherwise
  applying goes through `pkexec` (BatteryForge never sees your password).
  No control or no safe method means BatteryForge refuses and explains.
- **Power profiles** via `powerprofilesctl` when installed: active
  profile, drivers, and confirmed switching with read-back verification.
- **Tips** view with factual battery-care guidance, a complete in-app
  guide (also `GUIDE.md`), settings, and an honest Pro placeholder —
  nothing is paywalled in 1.0.1 and no checkout exists yet.

## Safety and privacy

- Fully offline: the renderer Content-Security-Policy sets
  `connect-src 'none'`; nothing is uploaded, ever.
- Sandboxed renderer (`contextIsolation`, no Node integration), narrow
  validated IPC, single-instance, and every child process is tracked and
  killed on quit — no zombie processes.
- External tools (`upower`, `powerprofilesctl`, `pkexec`) run through
  `spawn` argument arrays only, never a shell, with timeouts and
  output caps.
- The only system changes are the confirmed charge-limit write and the
  confirmed power-profile switch, both previewed and verified.
- Settings and history live in your user data directory with owner-only
  permissions.

## Install

Download the AppImage or `.deb` for Linux x64 from the release page and
verify it against `SHA256SUMS` before running:

```sh
sha256sum -c SHA256SUMS
chmod +x BatteryForge-1.0.1-linux-x86_64.AppImage
./BatteryForge-1.0.1-linux-x86_64.AppImage
# or: sudo apt install ./BatteryForge-1.0.1-linux-amd64.deb
```

Releases are **unsigned**; the checksums are the integrity check.
`upower` and `powerprofilesctl` are optional system tools — BatteryForge
works without them and says what is missing.

## Development

```sh
npm install
npm test          # unit tests with mock sysfs fixtures
npm run simulate  # full charge/discharge/alert/limit/profile simulation
npm start         # run the app
npm run dist:linux
```

Rust was assessed first for the history-statistics hot path and measured
against the JavaScript implementation; see `docs/RUST_ASSESSMENT.md` for
the numbers and the decision. Lessons from building and testing are in
`docs/LESSONS.md`.

## License

Proprietary A.R.J license — see `LICENSE`. Copyright (c) A.R.J.
Official home: https://github.com/ARJ-CODEX

## Download

BatteryForge 1.0.1 for Linux x86-64 (AppImage and `.deb`, unsigned) is published by
A.R.J at https://github.com/ARJ-CODEX/batteryforge/releases — download the
`BatteryForge-1.0.1-linux-x86_64.AppImage` or `BatteryForge-1.0.1-linux-amd64.deb` asset
and verify it against the release `SHA256SUMS` file before running.

## Closing the app

Closing the BatteryForge window always asks first: choose **Stay** to keep using
the app, or **Exit** to close it. Stay is the safe default. If unsaved data
or a running operation could be affected, the dialog says exactly what will
happen before you decide, and cleanup runs only after you confirm Exit, so
no helper processes or timers are left behind.
