# BatteryForge Guide

Owner: A.R.J. This guide mirrors the in-app Guide view.

## Overview

The Overview shows the primary battery gauge, charge percentage, status,
power rate, voltage, health, cycle count, and a time estimate, plus AC
adapter state and a charge-history chart recorded while the app runs. On a
desktop with no battery, BatteryForge says so plainly and still shows
adapters, power profiles, tips, and this guide.

## Batteries

Every battery reported by `/sys/class/power_supply` is listed with charge,
status, health (full-charge capacity divided by design capacity), cycles,
voltage, current, power, energy or charge capacity, temperature when
exposed, and manufacturer/model/technology when the firmware provides
them. When `upower` is installed, its data fills gaps; sysfs values win
where both exist. Fields the hardware does not expose are shown as
“not reported” rather than guessed.

## Battery insights

The Overview insights panel is free and computed locally: wear percent
(100 minus health) with a health grade, recorded discharge and charge
rates in percent per hour, the projected charge in one hour at the
recorded discharge rate, a runtime estimate at recorded average watts,
equivalent cycles recorded, and the deepest charge recorded. Rates need
at least 10 minutes and 2 percentage points of recorded movement, so a
single 1% step cannot fake a precise rate. Anything the hardware does not
report, or history has not recorded yet, shows as “—”.

## History and export

While BatteryForge runs, it records a sample at most every 5 seconds per
battery (time, percent, status, watts, volts, health) into a bounded
local history of at most 5,000 samples; the oldest samples are dropped
first. The History view charts percent and power, summarises
min/max/average, and exports CSV or JSON. A range filter (last hour, 6
hours, day, or week) narrows the chart, table, and statistics in the view;
exports always use the full recorded history, and JSON/report exports
include the insights summary. Exports are generated in the main process and never include
serial numbers. Clear history asks for confirmation first.

## Alerts

Set a low threshold (default 20%) and a critical threshold (default 10%)
in Alerts & Limits (Settings can enable or disable alerts). While discharging at or below a
threshold, BatteryForge shows an in-app banner and a desktop
notification, then stays quiet for the cooldown (default 30 minutes)
unless the level gets worse. Alerts re-arm after charge recovers past
the low threshold plus 2 points, or when charging starts, so a flickering
percentage cannot spam you. Two more free alerts share the same cooldown
and re-arm discipline: an opt-in charged reminder at your chosen percent
(default 90%, re-arms 2 points below it or when discharging starts), and
a high-temperature warning (default 50 °C, only when the hardware reports
temperature, re-arms 3 °C below the limit). Invalid alert settings are
refused with an explanation rather than silently changed.

## Charge limit

Some laptops expose a charge-limit control in sysfs
(`charge_control_end_threshold` or `charge_stop_threshold`). BatteryForge
reads it when present. To change it: choose a value from 50 to 100, press
Preview to see the exact file and method, then confirm. If the file is
writable by your user, no administrator prompt is needed; otherwise
applying asks through `pkexec` and BatteryForge never sees or stores your
password. If the hardware exposes no control, or no safe method exists,
BatteryForge refuses and explains why. Set the limit back to 100 for full
charge.

## Power profiles

When `powerprofilesctl` is installed, BatteryForge shows the active
profile (Performance, Balanced, or Power Saver) and each profile driver.
Switching asks for confirmation, runs `powerprofilesctl` with a fixed
argument list (never a shell), and verifies the result by reading the
active profile back. When the tool is absent, the section explains that
instead of pretending.

## Tips

The Tips view collects factual battery-care guidance: heat, partial
charging, charge limits for desk use, health interpretation, storage
charge, and cycle-count context. Tips are general information, not a
diagnosis of your specific battery.

## Data safety

BatteryForge is fully offline: the renderer has a Content-Security-Policy
with `connect-src 'none'`, and nothing is uploaded. Settings and history
live in your user data directory with owner-only permissions; saves are
verified by reading back, and a corrupt data file is preserved aside
instead of being overwritten. The serial
number, when shown, stays on screen and is excluded from every export.
The only system changes BatteryForge can make are the confirmed
charge-limit write and the confirmed power-profile switch.

## Troubleshooting

- **No battery shown on a laptop:** check that `/sys/class/power_supply`
  contains a `BAT` entry; some firmware hides it until the battery is
  reseated.
- **Missing health or cycles:** the firmware does not expose those
  attributes, which is common on budget hardware.
- **Time estimate missing:** it needs a power rate and energy values; it
  appears once the battery is clearly charging or discharging.
- **Notifications missing:** check your desktop notification settings;
  the in-app banner still appears.

## Platform notes

BatteryForge 1.0.4 is a Linux x64 app for Ubuntu-style desktops, shipped
as an unsigned AppImage and `.deb`. Verify downloads against
`SHA256SUMS`. `upower` and `powerprofilesctl` are optional system tools;
BatteryForge works without them and says what is missing.

## Closing the app

Closing BatteryForge always asks first: choose Stay to keep using the app, or Exit to close it. If something could be lost or interrupted — for example alert, charge-limit, or settings form changes you have not saved or applied — the dialog says exactly what will happen before you decide. Stay is the safe default. Cleanup runs only after you confirm Exit, so no helper processes, timers, or half-finished operations are left behind. Moving between views inside the app stays immediate unless unsaved data or a running operation would be affected.
