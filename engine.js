'use strict';
/* BatteryForge engine. Reads /sys/class/power_supply, optionally
   upower and powerprofilesctl via spawn argument arrays (never a shell).
   Charge-limit and profile changes are preview-first, confirm-gated, and
   fail closed. Every child process is tracked and killed on quit. */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const core = require('./core');

const DEFAULT_ROOT = '/sys/class/power_supply';
const SYSFS_FILES = [
  'type', 'present', 'status', 'capacity', 'capacity_level', 'health',
  'cycle_count', 'voltage_now', 'voltage_min_design', 'current_now',
  'power_now', 'energy_now', 'energy_full', 'energy_full_design',
  'charge_now', 'charge_full', 'charge_full_design',
  'time_to_empty_now', 'time_to_empty_avg', 'time_to_full_now', 'time_to_full_avg',
  'temp', 'manufacturer', 'model_name', 'serial_number', 'technology',
  'charge_control_start_threshold', 'charge_control_end_threshold',
  'charge_start_threshold', 'charge_stop_threshold', 'online',
];

/* System helpers (upower, powerprofilesctl, pkexec) are resolved only
   from fixed system directories and only when root-owned and not
   group/world-writable. Resolving pkexec through the inherited PATH
   would let a planted ~/bin/pkexec phish the administrator password,
   and AppImage LD_LIBRARY_PATH / LD_PRELOAD must never leak into
   system tools. */
const SYSTEM_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin'];
const FIXED_PATH = SYSTEM_DIRS.join(':');
function isTrustedBinary(candidate) {
  try {
    const st = fs.statSync(candidate); // follows symlinks to the real file
    return st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0 &&
      (st.mode & 0o111) !== 0;
  } catch { return false; }
}
function helperEnv() {
  const env = { PATH: FIXED_PATH, LC_ALL: 'C' };
  for (const key of ['HOME', 'USER', 'LOGNAME', 'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

const children = new Set();
let mutating = false; // main-process single-active-job claim (charge limit + profile)
/* Kill the child's whole process group (spawned detached, so it leads its
   own group): killing only the direct child would leave grandchildren
   orphaned and holding the output pipes. */
function killGroup(child, signal) {
  if (!child || child.pid == null) return;
  try { process.kill(-child.pid, signal); return; } catch { /* no group */ }
  try { child.kill(signal); } catch { /* already gone */ }
}
function killAllChildren() {
  for (const child of [...children]) killGroup(child, 'SIGKILL');
  children.clear();
}
function activeChildren() { return children.size; }

/* Default runner: spawn with an argument array, timeout, output cap,
   optional stdin. Tests inject a fake runner; no shell is ever involved.
   It settles on 'exit' (with a short drain grace), not only on 'close': a
   grandchild inheriting the pipes must not hang the wrapper after the
   direct child is gone. Timeout terminates the whole process group
   (SIGTERM, then SIGKILL, then a hard settle). */
function realRunner(file, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || 8000;
  return new Promise(resolve => {
    let child = null;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    // StringDecoder: per-chunk Buffer coercion corrupts multi-byte
    // UTF-8 split across pipe chunks into U+FFFD.
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    let done = false;
    let timedOut = false;
    let overflow = false;
    let timer = null, killTimer = null, hardTimer = null, drainTimer = null;
    function finish(code, error = null) {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(killTimer);
      clearTimeout(hardTimer); clearTimeout(drainTimer);
      if (child) {
        children.delete(child);
        killGroup(child, 'SIGKILL'); // no orphaned grandchildren
        try { child.stdout.destroy(); } catch { /* gone */ }
        try { child.stderr.destroy(); } catch { /* gone */ }
        try { if (child.stdin) child.stdin.destroy(); } catch { /* gone */ }
      }
      stdout += outDecoder.end();
      stderr += errDecoder.end();
      resolve({
        ok: code === 0 && !timedOut && !overflow && !error,
        code,
        stdout, stderr,
        error: error ? String(error).slice(0, 300)
          : timedOut ? `Command timed out after ${timeoutMs} ms`
          : overflow ? 'Command output exceeded the safety limit.' : null,
      });
    }
    function terminate() {
      killGroup(child, 'SIGTERM');
      clearTimeout(killTimer); clearTimeout(hardTimer);
      killTimer = setTimeout(() => killGroup(child, 'SIGKILL'), 800);
      hardTimer = setTimeout(() => finish(1), 2000);
    }
    try {
      child = spawn(file, args, {
        stdio: [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        shell: false,
        detached: true,
        windowsHide: true,
        cwd: '/',
        env: helperEnv(),
      });
    } catch (err) {
      finish(1, err && err.message || err);
      return;
    }
    children.add(child);
    timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    const CAP = 256 * 1024;
    child.stdout.on('data', d => {
      stdoutBytes += d.length;
      if (stdoutBytes <= CAP) stdout += outDecoder.write(d);
      else if (!overflow) { overflow = true; terminate(); }
    });
    child.stderr.on('data', d => {
      stderrBytes += d.length;
      if (stderrBytes <= CAP) stderr += errDecoder.write(d);
      else if (!overflow) { overflow = true; terminate(); }
    });
    child.on('error', err => finish(1, err && err.message || err));
    child.on('exit', code => {
      killGroup(child, 'SIGKILL'); // leader gone: reap pipe-holding grandchildren
      drainTimer = setTimeout(() => finish(code == null ? 1 : code), 75);
    });
    child.on('close', code => finish(code == null ? 1 : code));
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(String(opts.input));
    }
  });
}

function findBinary(name) {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  for (const dir of SYSTEM_DIRS) {
    const candidate = path.join(dir, name);
    if (isTrustedBinary(candidate)) return candidate;
  }
  return null;
}

function isUnder(p, root) {
  return p === root || p.startsWith(root + path.sep);
}

/* Resolve a supply directory and prove it stays inside the allowed root.
   A plain path.resolve prefix check is not enough: a symlinked entry
   (BAT0 -> /proc/..., -> /etc/..., -> anywhere) passes the prefix check
   while pointing outside. Real sysfs is the one legitimate exception:
   /sys/class/power_supply/BAT0 is itself a symlink into /sys/devices/...,
   so for the real root the resolved path must stay under /sys. Returns
   the resolved directory, or null when it escapes. */
async function resolveSupplyDir(root, dir) {
  try {
    const [realRoot, realDir] = await Promise.all([
      fsp.realpath(root), fsp.realpath(dir)]);
    if (isUnder(realDir, realRoot)) return realDir;
    if (path.resolve(root) === DEFAULT_ROOT && isUnder(realDir, '/sys')) {
      return realDir;
    }
    return null;
  } catch { return null; }
}

/* Same proof for one attribute file inside a resolved supply directory:
   a symlinked attribute must not redirect reads (or the charge-limit
   write, which may run through pkexec) outside the directory / /sys. */
async function resolveSupplyFile(realDir, name) {
  try {
    const realFile = await fsp.realpath(path.join(realDir, name));
    if (isUnder(realFile, realDir)) return realFile;
    if (isUnder(realDir, '/sys') && isUnder(realFile, '/sys')) return realFile;
    return null;
  } catch { return null; }
}

/* Bounded attribute read: at most 512 bytes, with a timeout so a hung
   firmware attribute cannot stall every refresh forever. */
async function readSmallFile(file) {
  const st = await fsp.stat(file);
  if (!st.isFile()) throw new Error('not a regular file');
  const read = (async () => {
    const handle = await fsp.open(file, 'r');
    try {
      const buf = Buffer.alloc(512);
      const { bytesRead } = await handle.read(buf, 0, 512, 0);
      return buf.toString('utf8', 0, bytesRead);
    } finally { await handle.close().catch(() => {}); }
  })();
  return Promise.race([read,
    new Promise((_, reject) => setTimeout(() => reject(new Error('read timeout')), 1500))]);
}

async function readSupplyDir(dir) {
  const files = {};
  let realDir = null;
  try { realDir = await fsp.realpath(dir); } catch { return files; }
  for (const name of SYSFS_FILES) {
    try {
      const realFile = await resolveSupplyFile(realDir, name);
      if (!realFile) continue; // symlinked outside the supply dir: skip
      const raw = await readSmallFile(realFile);
      files[name] = raw.slice(0, 256).trim();
    } catch { /* attribute not exposed by this hardware */ }
  }
  return files;
}

async function readPowerSupply(root = DEFAULT_ROOT) {
  let entries = [];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return { batteries: [], adapters: [], rootAvailable: false,
      entriesTruncated: false, entriesTotal: 0 };
  }
  const batteries = [];
  const adapters = [];
  // Valid names first, cap second: slicing raw entries first could sample
  // away a real battery behind unrelated power-supply entries.
  const validEntries = entries.filter(e =>
    core.BATTERY_NAME_RE.test(e.name) && !e.name.includes('..'));
  for (const entry of validEntries.slice(0, 32)) {
    // Symlink guard: the resolved entry must stay inside the root
    // (or under /sys for the real sysfs root), never /proc, /dev, or home.
    const realDir = await resolveSupplyDir(root, path.join(root, entry.name));
    if (!realDir) continue;
    const files = await readSupplyDir(realDir);
    const type = (files.type || '').toLowerCase();
    if (type === 'battery') batteries.push(core.parseSysfsBattery(entry.name, files));
    else if (type === 'mains' || type === 'usb' || files.online !== undefined) {
      adapters.push(core.parseSysfsAdapter(entry.name, files));
    }
  }
  batteries.sort((a, b) => a.name.localeCompare(b.name));
  adapters.sort((a, b) => a.name.localeCompare(b.name));
  return { batteries, adapters, rootAvailable: true,
    entriesTruncated: validEntries.length > 32, entriesTotal: validEntries.length };
}

async function upowerBatteries(runner, binary) {
  const list = await runner(binary, ['-e'], { timeoutMs: 6000 });
  // A failed upower must not be reported as "available, no batteries".
  if (!list.ok) return { list: [], ok: false, truncated: false, total: 0, failed: 0 };
  const allPaths = list.stdout.split('\n').map(s => s.trim())
    .filter(s => /^\/org\/freedesktop\/UPower\/devices\/[A-Za-z0-9_]+$/.test(s) && /battery/i.test(s));
  const paths = allPaths.slice(0, 8);
  const out = new Array(paths.length).fill(null);
  let failed = 0;
  let next = 0;
  async function worker() {
    while (next < paths.length) {
      const i = next++;
      const info = await runner(binary, ['-i', paths[i]], { timeoutMs: 6000 });
      if (info.ok) out[i] = core.parseUpower(info.stdout);
      else failed++;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker));
  return { list: out.filter(Boolean), ok: true,
    truncated: allPaths.length > 8, total: allPaths.length, failed };
}

async function powerProfiles(runner, binary) {
  if (!binary) return { available: false, active: null, profiles: [] };
  const list = await runner(binary, ['list'], { timeoutMs: 6000 });
  if (!list.ok) return { available: false, active: null, profiles: [],
    error: 'powerprofilesctl is installed but did not answer.' };
  const parsed = core.parsePowerProfiles(list.stdout);
  if (!parsed.active) {
    const get = await runner(binary, ['get'], { timeoutMs: 6000 });
    const name = get.ok ? get.stdout.trim().toLowerCase() : '';
    if (core.PROFILES.includes(name)) parsed.active = name;
  }
  return { available: parsed.profiles.length > 0, ...parsed };
}

let defaultSnapshotInFlight = null;
function snapshot(opts = {}) {
  // Coalesce overlapping default snapshots: the renderer refresh timer
  // must not stack upower/powerprofilesctl process trees when a helper
  // is slow. Injected-opts calls (tests) always run directly.
  if (opts.root || opts.runner || opts.findBinary) return snapshotInner(opts);
  if (!defaultSnapshotInFlight) {
    defaultSnapshotInFlight = snapshotInner(opts)
      .finally(() => { defaultSnapshotInFlight = null; });
  }
  return defaultSnapshotInFlight;
}
async function snapshotInner(opts = {}) {
  const root = opts.root || DEFAULT_ROOT;
  const runner = opts.runner || realRunner;
  const find = opts.findBinary || findBinary;
  const supply = await readPowerSupply(root);
  let batteries = supply.batteries;
  const upowerBin = find('upower');
  let upowerAvailable = false, upowerTruncated = false, upowerTotal = 0;
  let upowerError = false, upowerFailed = 0;
  if (upowerBin) {
    const upsResult = await upowerBatteries(runner, upowerBin);
    const ups = upsResult.list;
    upowerTruncated = upsResult.truncated === true;
    upowerTotal = upsResult.total || ups.length;
    upowerAvailable = upsResult.ok === true;
    upowerError = !upsResult.ok;
    upowerFailed = upsResult.failed || 0;
    batteries = batteries.map(b => {
      const match = ups.find(u => u.nativePath === b.name) ||
        (ups.length === 1 && batteries.length === 1 ? ups[0] : null);
      return match ? core.mergeUpower(b, match) : b;
    });
    // A battery upower sees but sysfs does not is still worth showing.
    if (!batteries.length && ups.length) {
      batteries = ups.map((u, i) => core.mergeUpower(
        core.parseSysfsBattery(u.nativePath || `BAT${i}`, { type: 'Battery' }), u));
    }
  }
  const profiles = await powerProfiles(runner, find('powerprofilesctl'));
  return {
    at: Date.now(),
    batteries,
    adapters: supply.adapters,
    noBattery: !batteries.some(b => b.present !== false),
    rootAvailable: supply.rootAvailable,
    upowerAvailable,
    powerProfiles: profiles,
    chargeLimitSupported: batteries.some(b => b.chargeLimitFile),
    entriesTruncated: supply.entriesTruncated === true,
    entriesTotal: supply.entriesTotal || 0,
    upowerTruncated, upowerTotal, upowerError, upowerFailed,
  };
}

/* --- Charge limit: preview first, fail closed -------------------------- */
async function chargeLimitPlan(input, opts = {}) {
  const root = opts.root || DEFAULT_ROOT;
  const find = opts.findBinary || findBinary;
  const v = core.validateChargeLimit(input);
  if (!v.ok) return { ok: false, canApply: false, error: v.error };
  const dir = path.join(root, v.battery);
  // Defence in depth: lexical containment first, then realpath containment
  // so a symlinked battery directory cannot escape the supply root
  // (real sysfs entries resolve under /sys, which is the allowed root).
  if (!path.resolve(dir).startsWith(path.resolve(root) + path.sep)) {
    return { ok: false, canApply: false, error: 'Battery path escapes the power-supply directory.' };
  }
  const realDir = await resolveSupplyDir(root, dir);
  if (!realDir) {
    return { ok: false, canApply: false, error: 'Battery path escapes the power-supply directory.' };
  }
  const files = await readSupplyDir(realDir);
  if ((files.type || '').toLowerCase() !== 'battery') {
    return { ok: false, canApply: false, error: `${v.battery} is not a battery on this system.` };
  }
  if (String(files.present).trim() === '0') {
    return { ok: true, canApply: false, battery: v.battery, value: v.value,
      current: null, method: 'unavailable',
      preview: `${v.battery} is reported as not present, so its charge limit cannot be changed. Insert the battery and preview again.` };
  }
  // A threshold file with a garbage/out-of-range value is not a usable
  // control (core.chargeLimitFile agrees): refuse instead of planning a
  // privileged write over a file we cannot even read back meaningfully.
  const usable = k => { const v = core.intOrNull(files[k]);
    return v !== null && v >= 0 && v <= 100; };
  const fileName = usable('charge_control_end_threshold')
    ? 'charge_control_end_threshold'
    : (usable('charge_stop_threshold') ? 'charge_stop_threshold' : null);
  if (!fileName) {
    return { ok: true, canApply: false, battery: v.battery, value: v.value,
      current: null, method: 'unavailable',
      preview: `${v.battery} does not expose a charge-limit control in sysfs, so BatteryForge cannot change it. This is a hardware/firmware limit, not an app setting.` };
  }
  // The write target itself must resolve inside the supply directory:
  // a symlinked threshold file must never redirect the (possibly pkexec)
  // write to /proc, /dev, or any other file.
  const target = await resolveSupplyFile(realDir, fileName);
  if (!target) {
    return { ok: false, canApply: false, error: 'Charge-limit path escapes the power-supply directory.' };
  }
  try {
    if (!(await fsp.stat(target)).isFile()) throw new Error('not regular');
  } catch {
    return { ok: false, canApply: false, error: 'Charge-limit path is not a regular file; refusing to write to it.' };
  }
  const current = core.intOrNull(files[fileName]);
  let writable = false;
  try { await fsp.access(target, fs.constants.W_OK); writable = true; } catch { writable = false; }
  const isRealSysfs = path.resolve(root) === path.resolve(DEFAULT_ROOT);
  let method = 'unavailable';
  if (writable) method = 'direct';
  else if (isRealSysfs && find('pkexec') && isTrustedBinary('/usr/bin/tee')) method = 'pkexec';
  const canApply = method !== 'unavailable';
  const preview = canApply
    ? `Write ${v.value} to ${target} (currently ${current === null ? 'unknown' : current}). ` +
      (method === 'direct'
        ? 'The file is writable by your user, so no administrator prompt is needed.'
        : 'The file is not writable by your user, so applying will ask for administrator approval through pkexec. BatteryForge never stores your password.') +
      ' Charging will stop near this percentage until you change it back to 100.'
    : `${target} exists (currently ${current === null ? 'unknown' : current}) but is not writable and no safe privilege path is available, so BatteryForge will not attempt the change.`;
  return { ok: true, canApply, battery: v.battery, value: v.value, current,
    method, target, fileName, preview };
}

async function applyChargeLimit(input, opts = {}) {
  if (mutating) return { ok: false, busy: true,
    error: 'Another battery change is in progress. Wait for it to finish, then confirm again.' };
  mutating = true;
  try { return await applyChargeLimitInner(input, opts); }
  finally { mutating = false; }
}
async function applyChargeLimitInner(input, opts = {}) {
  const runner = opts.runner || realRunner;
  const v = core.validateChargeLimit(input);
  if (!v.ok) return { ok: false, error: v.error };
  if (!v.confirmed) return { ok: false, error: 'Confirmation is required before changing the charge limit.' };
  const plan = await chargeLimitPlan(input, opts);
  if (!plan.ok || !plan.canApply) {
    return { ok: false, error: plan.error || plan.preview || 'Charge limit cannot be applied safely.' };
  }
  if (plan.method === 'direct') {
    try {
      // Re-check immediately before writing: a target swapped for a FIFO
      // or device after planning must not hang or redirect the write.
      if (!(await fsp.stat(plan.target)).isFile()) {
        return { ok: false, error: 'Charge-limit path is not a regular file; nothing was changed.' };
      }
      await fsp.writeFile(plan.target, `${plan.value}\n`, 'utf8');
    } catch (err) {
      return { ok: false, error: `Writing the charge limit failed: ${String(err.message || err).slice(0, 200)}` };
    }
  } else if (plan.method === 'pkexec') {
    const find = opts.findBinary || findBinary;
    const pkexec = find('pkexec');
    if (!pkexec) return { ok: false, error: 'pkexec is not available; nothing was changed.' };
    // Argument array only: pkexec runs tee on the one validated sysfs path,
    // and the validated integer arrives on stdin. No shell anywhere.
    const res = await runner(pkexec, ['/usr/bin/tee', plan.target],
      { timeoutMs: 120000, input: `${plan.value}\n` });
    if (!res.ok) {
      return { ok: false, error: 'Administrator approval was declined or the write failed; nothing was changed.' };
    }
  } else {
    return { ok: false, error: 'No safe method is available; nothing was changed.' };
  }
  // Verify by re-reading; report honestly if firmware clamped the value.
  let after = null;
  try { after = core.intOrNull(await readSmallFile(plan.target)); } catch { after = null; }
  return { ok: after === plan.value, battery: plan.battery, value: plan.value,
    current: after, method: plan.method,
    error: after === plan.value ? null
      : `The limit now reads ${after === null ? 'unknown' : after} instead of ${plan.value}; the firmware may have clamped or rejected it.` };
}

async function setPowerProfile(input, opts = {}) {
  if (mutating) return { ok: false, busy: true,
    error: 'Another battery change is in progress. Wait for it to finish, then confirm again.' };
  mutating = true;
  try { return await setPowerProfileInner(input, opts); }
  finally { mutating = false; }
}
async function setPowerProfileInner(input, opts = {}) {
  const runner = opts.runner || realRunner;
  const find = opts.findBinary || findBinary;
  const v = core.validateProfile(input);
  if (!v.ok) return { ok: false, error: v.error };
  if (!v.confirmed) return { ok: false, error: 'Confirmation is required before switching the power profile.' };
  const binary = find('powerprofilesctl');
  if (!binary) return { ok: false, error: 'powerprofilesctl is not installed; nothing was changed.' };
  const res = await runner(binary, ['set', v.profile], { timeoutMs: 15000 });
  if (!res.ok) {
    return { ok: false, error: `Switching to ${v.profile} failed${res.stderr ? ': ' + res.stderr.trim().slice(0, 200) : ''}.` };
  }
  const after = await powerProfiles(runner, binary);
  return { ok: after.active === v.profile, profile: v.profile, active: after.active,
    error: after.active === v.profile ? null
      : `The active profile now reads ${after.active || 'unknown'} instead of ${v.profile}.` };
}

module.exports = {
  DEFAULT_ROOT, SYSFS_FILES, SYSTEM_DIRS, snapshot, readPowerSupply, readSupplyDir,
  chargeLimitPlan, applyChargeLimit, setPowerProfile,
  findBinary, isTrustedBinary, helperEnv, realRunner, killAllChildren, activeChildren,
  isMutating: () => mutating,
  resolveSupplyDir, resolveSupplyFile,
};
