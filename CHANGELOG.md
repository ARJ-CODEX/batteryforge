# Changelog

## 1.0.1 — December 17, 2026

- Back/close law: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (alert, charge-limit, or settings form changes you have not saved or applied). Cleanup runs only after Exit is confirmed, leaving no zombie or orphaned processes.
- Internal navigation stays immediate unless unsaved data or a running operation would be affected.
- Hardening in this build: helper commands now run in their own process group and are terminated as a group on timeout or exit; charge and health bars now render at their true width under the strict content security policy; battery paths are verified after symlink resolution so a charge-limit write can never be redirected outside the power-supply directory; pending history is flushed on quit instead of being dropped.
- Permanent-test audit: a battery can no longer be sampled away behind unrelated power-supply entries, charge-limit/profile changes run one at a time, truncated device lists are reported, and refresh preserves keyboard focus.
- Guide updated in the app and in GUIDE.md. Native Linux AppImage and `.deb` rebuilt, unsigned, with SHA256SUMS.


## 1.0.0

- First release by A.R.J: sysfs/upower battery monitoring, health and
  time estimates, bounded local history with CSV/JSON export,
  low-battery alerts with cooldown and hysteresis, preview-first
  charge-limit control, power-profile switching, tips, in-app guide,
  AppImage and .deb packaging (unsigned, with SHA256SUMS).
