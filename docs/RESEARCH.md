# Research Notes — BatteryForge

Owner: A.R.J. Facts the implementation is built on, recorded so they do
not have to be re-derived.

## Data sources

- `/sys/class/power_supply/<name>/` is the kernel power-supply class.
  Batteries report `type=Battery`; adapters report `type=Mains` (or USB
  variants) with an `online` flag. Units are micro-units: `voltage_now`
  in µV, `current_now` in µA, `power_now` in µW, `energy_*` in µWh,
  `charge_*` in µAh, `temp` in tenths of a degree Celsius.
- Attribute availability varies widely by firmware. `capacity`,
  `status`, and `present` are near-universal; `cycle_count`, `health`,
  `temp`, `energy_full_design`, and the charge-threshold files are
  optional. The app therefore treats every field as nullable and shows
  “not reported” instead of inventing values.
- Health is defined as full-charge capacity divided by design capacity
  (`energy_full / energy_full_design`, or the `charge_*` equivalents).
  This matches the `capacity` percentage `upower` reports.
- `upower -e` lists device object paths; `upower -i <path>` prints
  key/value lines including `percentage`, `capacity`, `energy-rate`,
  `time to empty/full`, and `native-path` (the sysfs name, used for
  merging). Keys may contain spaces (`time to empty`), which the parser
  must allow.
- `powerprofilesctl list` marks the active profile with `*` and prints
  a `Driver:` line per profile; `powerprofilesctl get/set <profile>`
  reads and switches. Profiles are `performance`, `balanced`, and
  `power-saver`.
- Charge limits, where firmware supports them, appear as
  `charge_control_end_threshold` (newer kernels) or
  `charge_stop_threshold` (older/vendor drivers), values 0–100. They are
  normally root-writable only, hence the preview → confirm → `pkexec`
  plan with read-back verification, failing closed when no safe path
  exists.

## Design decisions

- Time estimates prefer kernel `time_to_empty_now`/`time_to_full_now`
  (or the `_avg` variants), then fall back to energy ÷ power rate, and
  are discarded when absurd (negative or over a week).
- Alerts only fire while discharging, with separate low/critical
  thresholds, a cooldown, worsening-level breakthrough, and hysteresis
  re-arm at low + 2 points or on charging.
- History is bounded (5,000 samples, oldest dropped) and recorded at
  most every 5 seconds, so storage and per-refresh statistics cost stay
  flat no matter how long the app runs.
- Serial numbers are display-only: excluded from CSV, JSON, and report
  exports at the core layer, not just hidden in the UI.
- No network access anywhere; optional system tools are detected by
  PATH lookup and invoked with argument arrays, timeouts, and output
  caps.
