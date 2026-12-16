'use strict';
/* BatteryForge engine by A.R.J. Reads /sys/class/power_supply, optionally
   upower and powerprofilesctl via execFile argument arrays (never a shell).
   Charge-limit and profile changes are preview-first, confirm-gated, and
   fail closed. Every child process is tracked and killed on quit. */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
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

const children = new Set();
function killAllChildren() {
  for (const child of [...children]) {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  children.clear();
}
function activeChildren() { return children.size; }

/* Default runner: execFile with an argument array, timeout, output cap,
   optional stdin. Tests inject a fake runner; no shell is ever involved. */
function realRunner(file, args, opts = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = execFile(file, args, {
        timeout: opts.timeoutMs || 8000,
        maxBuffer: 256 * 1024,
        shell: false,
        windowsHide: true,
      }, (err, stdout, stderr) => {
        children.delete(child);
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
          stdout: String(stdout || ''), stderr: String(stderr || ''),
          error: err ? String(err.message || err).slice(0, 300) : null,
        });
      });
    } catch (err) {
      resolve({ ok: false, code: 1, stdout: '', stderr: '', error: String(err).slice(0, 300) });
      return;
    }
    children.add(child);
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(String(opts.input));
    }
  });
}

function findBinary(name, envPath = process.env.PATH || '') {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  for (const dir of envPath.split(':').filter(Boolean).slice(0, 64)) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* keep looking */ }
  }
  return null;
}

async function readSupplyDir(dir) {
  const files = {};
  for (const name of SYSFS_FILES) {
    try {
      const raw = await fsp.readFile(path.join(dir, name), 'utf8');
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
    return { batteries: [], adapters: [], rootAvailable: false };
  }
  const batteries = [];
  const adapters = [];
  for (const entry of entries.slice(0, 32)) {
    if (!core.BATTERY_NAME_RE.test(entry.name) || entry.name.includes('..')) continue;
    const files = await readSupplyDir(path.join(root, entry.name));
    const type = (files.type || '').toLowerCase();
    if (type === 'battery') batteries.push(core.parseSysfsBattery(entry.name, files));
    else if (type === 'mains' || type === 'usb' || files.online !== undefined) {
      adapters.push(core.parseSysfsAdapter(entry.name, files));
    }
  }
  batteries.sort((a, b) => a.name.localeCompare(b.name));
  adapters.sort((a, b) => a.name.localeCompare(b.name));
  return { batteries, adapters, rootAvailable: true };
}

async function upowerBatteries(runner, binary) {
  const list = await runner(binary, ['-e'], { timeoutMs: 6000 });
  if (!list.ok) return [];
  const paths = list.stdout.split('\n').map(s => s.trim())
    .filter(s => /^\/org\/freedesktop\/UPower\/devices\/[A-Za-z0-9_]+$/.test(s) && /battery/i.test(s))
    .slice(0, 8);
  const out = [];
  for (const p of paths) {
    const info = await runner(binary, ['-i', p], { timeoutMs: 6000 });
    if (info.ok) out.push(core.parseUpower(info.stdout));
  }
  return out;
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

async function snapshot(opts = {}) {
  const root = opts.root || DEFAULT_ROOT;
  const runner = opts.runner || realRunner;
  const find = opts.findBinary || findBinary;
  const supply = await readPowerSupply(root);
  let batteries = supply.batteries;
  const upowerBin = find('upower');
  let upowerAvailable = false;
  if (upowerBin) {
    const ups = await upowerBatteries(runner, upowerBin);
    upowerAvailable = true;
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
    noBattery: batteries.length === 0,
    rootAvailable: supply.rootAvailable,
    upowerAvailable,
    powerProfiles: profiles,
    chargeLimitSupported: batteries.some(b => b.chargeLimitFile),
  };
}

/* --- Charge limit: preview first, fail closed -------------------------- */
async function chargeLimitPlan(input, opts = {}) {
  const root = opts.root || DEFAULT_ROOT;
  const find = opts.findBinary || findBinary;
  const v = core.validateChargeLimit(input);
  if (!v.ok) return { ok: false, canApply: false, error: v.error };
  const dir = path.join(root, v.battery);
  // Defence in depth: the resolved path must stay inside the supply root.
  if (!path.resolve(dir).startsWith(path.resolve(root) + path.sep)) {
    return { ok: false, canApply: false, error: 'Battery path escapes the power-supply directory.' };
  }
  const files = await readSupplyDir(dir);
  if ((files.type || '').toLowerCase() !== 'battery') {
    return { ok: false, canApply: false, error: `${v.battery} is not a battery on this system.` };
  }
  const fileName = files.charge_control_end_threshold !== undefined
    ? 'charge_control_end_threshold'
    : (files.charge_stop_threshold !== undefined ? 'charge_stop_threshold' : null);
  if (!fileName) {
    return { ok: true, canApply: false, battery: v.battery, value: v.value,
      current: null, method: 'unavailable',
      preview: `${v.battery} does not expose a charge-limit control in sysfs, so BatteryForge cannot change it. This is a hardware/firmware limit, not an app setting.` };
  }
  const target = path.join(dir, fileName);
  const current = core.intOrNull(files[fileName]);
  let writable = false;
  try { await fsp.access(target, fs.constants.W_OK); writable = true; } catch { writable = false; }
  const isRealSysfs = path.resolve(root) === path.resolve(DEFAULT_ROOT);
  let method = 'unavailable';
  if (writable) method = 'direct';
  else if (isRealSysfs && find('pkexec') && fs.existsSync('/usr/bin/tee')) method = 'pkexec';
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
  try { after = core.intOrNull(await fsp.readFile(plan.target, 'utf8')); } catch { after = null; }
  return { ok: after === plan.value, battery: plan.battery, value: plan.value,
    current: after, method: plan.method,
    error: after === plan.value ? null
      : `The limit now reads ${after === null ? 'unknown' : after} instead of ${plan.value}; the firmware may have clamped or rejected it.` };
}

async function setPowerProfile(input, opts = {}) {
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
  DEFAULT_ROOT, SYSFS_FILES, snapshot, readPowerSupply, readSupplyDir,
  chargeLimitPlan, applyChargeLimit, setPowerProfile,
  findBinary, realRunner, killAllChildren, activeChildren,
};
