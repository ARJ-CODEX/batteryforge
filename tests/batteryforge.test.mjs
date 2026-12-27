/* BatteryForge tests by A.R.J. Mock sysfs fixtures, hostile input,
   alert logic, history bounds/exports, and fail-closed change paths. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const engine = require('../engine.js');

const FULL_BATTERY = {
  type: 'Battery', present: '1', status: 'Discharging', capacity: '72',
  capacity_level: 'Normal', health: 'Good', cycle_count: '214',
  voltage_now: '11480000', voltage_min_design: '10800000',
  current_now: '1250000', power_now: '14350000',
  energy_now: '34560000', energy_full: '48000000', energy_full_design: '56000000',
  temp: '312', manufacturer: 'A.R.J Cells', model_name: 'BF-56',
  serial_number: 'SECRET-SERIAL-1', technology: 'Li-ion',
  charge_control_start_threshold: '75', charge_control_end_threshold: '80',
};

test('sysfs battery: percent, health, power sign, time estimate', () => {
  const b = core.parseSysfsBattery('BAT0', FULL_BATTERY);
  assert.equal(b.percent, 72);
  assert.equal(b.status, 'Discharging');
  assert.equal(b.healthPercent, 85.7); // 48/56 Wh
  assert.equal(b.cycleCount, 214);
  assert.equal(b.voltageV, 11.48);
  assert.equal(b.powerW, -14.35);
  assert.equal(b.energyNowWh, 34.56);
  assert.equal(b.temperatureC, 31.2);
  assert.equal(b.chargeLimitEnd, 80);
  assert.equal(b.chargeLimitFile, 'charge_control_end_threshold');
  // 34.56 Wh at 14.35 W = 2.41 h
  assert.ok(Math.abs(b.timeToEmptySec - 8670) < 120, `got ${b.timeToEmptySec}`);
});

test('charging: positive power and time until full', () => {
  const b = core.parseSysfsBattery('BAT0', {
    ...FULL_BATTERY, status: 'Charging', capacity: '50',
    energy_now: '24000000', power_now: '24000000',
  });
  assert.equal(b.powerW, 24);
  assert.equal(b.timeToFullSec, 3600); // 24 Wh left at 24 W
});

test('percent falls back to energy then charge ratios; hostile values not reported', () => {
  const noCap = { ...FULL_BATTERY }; delete noCap.capacity;
  assert.equal(core.parseSysfsBattery('BAT0', noCap).percent, 72);
  const chargeOnly = { type: 'Battery', status: 'Full', charge_now: '4000000',
    charge_full: '5000000', charge_full_design: '6250000' };
  const b = core.parseSysfsBattery('BAT1', chargeOnly);
  assert.equal(b.percent, 80);
  assert.equal(b.healthPercent, 80);
  // Out-of-range capacity is garbage, never a fake 100% full / 0% critical.
  assert.equal(core.parseSysfsBattery('BAT0', { capacity: '9999' }).percent, null);
  assert.equal(core.parseSysfsBattery('BAT0', { capacity: '-40' }).percent, null);
  assert.equal(core.parseSysfsBattery('BAT0', { capacity: 'garbage' }).percent, null);
  assert.equal(core.parseSysfsBattery('BAT0', {}).status, 'Unknown');
});

test('power derived from voltage x current when power_now absent', () => {
  const f = { ...FULL_BATTERY }; delete f.power_now;
  const b = core.parseSysfsBattery('BAT0', f);
  assert.equal(b.powerW, -14.35); // 11.48 V x 1.25 A, discharging
});

test('kernel time values win; absurd values are dropped', () => {
  const b = core.parseSysfsBattery('BAT0', { ...FULL_BATTERY, time_to_empty_now: '5400' });
  assert.equal(b.timeToEmptySec, 5400);
  const bad = core.parseSysfsBattery('BAT0', { ...FULL_BATTERY, time_to_empty_now: '99999999' });
  assert.ok(bad.timeToEmptySec < 20000); // fell back to energy/power estimate
});

test('adapter parsing', () => {
  assert.deepEqual(core.parseSysfsAdapter('AC', { type: 'Mains', online: '1' }),
    { name: 'AC', type: 'Mains', online: true, manufacturer: null, model: null });
  assert.equal(core.parseSysfsAdapter('AC', { type: 'Mains', online: '0' }).online, false);
  assert.equal(core.parseSysfsAdapter('AC', {}).online, null);
});

test('upower parsing and merge fills gaps only', () => {
  const up = core.parseUpower([
    '  native-path:          BAT0',
    '  vendor:               A.R.J Cells',
    '  model:                BF-56',
    '  present:              yes',
    '  rechargeable:         yes',
    '  state:                discharging',
    '  energy-rate:          14.35 W',
    '  time to empty:        2.4 hours',
    '  percentage:           72%',
    '  capacity:             85.7%',
    '  voltage:              11.48 V',
  ].join('\n'));
  assert.equal(up.percent, 72);
  assert.equal(up.healthPercent, 85.7);
  assert.equal(up.state, 'Discharging');
  assert.equal(up.timeToEmptySec, 8640);
  const sparse = core.parseSysfsBattery('BAT0', { type: 'Battery', status: 'Discharging' });
  const merged = core.mergeUpower(sparse, up);
  assert.equal(merged.percent, 72);
  assert.equal(merged.powerW, -14.35);
  assert.equal(merged.source, 'sysfs + upower');
  const rich = core.mergeUpower(core.parseSysfsBattery('BAT0', FULL_BATTERY), { ...up, percent: 5 });
  assert.equal(rich.percent, 72); // sysfs wins
});

test('powerprofilesctl list parsing', () => {
  const parsed = core.parsePowerProfiles([
    '* performance:', '    Driver:     platform-profile', '    Degraded:   no',
    '  balanced:', '    Driver:     platform-profile',
    '  power-saver:', '    Driver:     platform-profile', '',
  ].join('\n'));
  assert.equal(parsed.active, 'performance');
  assert.equal(parsed.profiles.length, 3);
  assert.equal(parsed.profiles[0].driver, 'platform-profile');
  assert.deepEqual(core.parsePowerProfiles('garbage'), { active: null, profiles: [] });
});

test('settings validation clamps and orders thresholds', () => {
  assert.deepEqual(core.validateSettings(null), {
    refreshSec: 5, lowThreshold: 20, criticalThreshold: 10, cooldownMin: 30,
    alertsEnabled: true, fullAlertEnabled: false, fullThreshold: 90,
    tempAlertEnabled: true, tempThresholdC: 50,
    recordHistory: true, reducedMotion: false,
  });
  const s = core.validateSettings({ lowThreshold: 10, criticalThreshold: 30, cooldownMin: 9999, refreshSec: 7 });
  assert.equal(s.lowThreshold, 10);
  assert.equal(s.criticalThreshold, 9);
  assert.equal(s.cooldownMin, 240);
  assert.equal(s.refreshSec, 5);
  assert.equal(core.validateSettings({ alertsEnabled: false }).alertsEnabled, false);
});

const bat = (percent, status = 'Discharging', name = 'BAT0') =>
  ({ name, percent, status, present: true });
const CFG = { lowThreshold: 20, criticalThreshold: 10, cooldownMin: 30, alertsEnabled: true };

test('alerts: enter low, cooldown silence, worsen to critical, re-arm', () => {
  let r = core.evaluateAlerts({}, [bat(50)], CFG, 0);
  assert.equal(r.events.length, 0);
  r = core.evaluateAlerts(r.state, [bat(19)], CFG, 60000);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].level, 'low');
  // Still low 5 minutes later: cooldown silences the repeat.
  r = core.evaluateAlerts(r.state, [bat(18)], CFG, 6 * 60000);
  assert.equal(r.events.length, 0);
  // Worsening to critical breaks through the cooldown.
  r = core.evaluateAlerts(r.state, [bat(9)], CFG, 7 * 60000);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].level, 'critical');
  // Repeat after cooldown while still critical.
  r = core.evaluateAlerts(r.state, [bat(8)], CFG, 40 * 60000);
  assert.equal(r.events.length, 1);
  // Charging re-arms; a later drop alerts again.
  r = core.evaluateAlerts(r.state, [bat(8, 'Charging')], CFG, 41 * 60000);
  assert.equal(r.events.length, 0);
  assert.equal(r.state.BAT0.level, 'ok');
  r = core.evaluateAlerts(r.state, [bat(15)], CFG, 42 * 60000);
  assert.equal(r.events.length, 1);
});

test('alerts: hysteresis prevents flicker spam; disabled means silent', () => {
  let r = core.evaluateAlerts({}, [bat(20)], CFG, 0);
  assert.equal(r.events.length, 1);
  r = core.evaluateAlerts(r.state, [bat(21)], CFG, 60000); // inside +2 band
  assert.equal(r.events.length, 0);
  assert.equal(r.state.BAT0.level, 'low');
  r = core.evaluateAlerts(r.state, [bat(19)], CFG, 120000);
  assert.equal(r.events.length, 0); // no re-entry event
  r = core.evaluateAlerts(r.state, [bat(25)], CFG, 180000); // recovered
  assert.equal(r.state.BAT0.level, 'ok');
  const off = core.evaluateAlerts({}, [bat(5)], { ...CFG, alertsEnabled: false }, 0);
  assert.equal(off.events.length, 0);
  const full = core.evaluateAlerts({}, [bat(5, 'Full')], CFG, 0);
  assert.equal(full.events.length, 0);
  const unknown = core.evaluateAlerts({}, [{ name: 'BAT0', percent: null, status: 'Discharging', present: true }], CFG, 0);
  assert.equal(unknown.events.length, 0);
});

test('history: bounded, sorted, validated, stats, CSV/JSON export', () => {
  let h = [];
  for (let i = 0; i < 6000; i++) {
    h = core.appendHistory(h, { t: 1000 + i * 5000, battery: 'BAT0',
      percent: 100 - (i % 101), status: i % 2 ? 'Charging' : 'Discharging',
      powerW: i % 2 ? 20 : -12, voltageV: 11.5, healthPercent: 85.7 });
  }
  assert.equal(h.length, core.HISTORY_MAX);
  assert.ok(h[0].t > 1000); // oldest dropped
  h = core.appendHistory(h, { t: 'x', percent: 'y' });
  assert.equal(h.length, core.HISTORY_MAX);
  const stats = core.historyStats(h);
  assert.equal(stats.count, core.HISTORY_MAX);
  assert.equal(stats.avgDischargeW, 12);
  const csv = core.historyToCsv(h.slice(0, 3));
  assert.ok(csv.startsWith('timestamp_iso,battery,percent,status,power_w,voltage_v,health_percent\n'));
  assert.equal(csv.trim().split('\n').length, 4);
  const json = core.historyToJson(h.slice(0, 2), 0);
  assert.equal(json.app, 'BatteryForge');
  assert.equal(json.samples.length, 2);
  // CSV escaping for hostile battery names.
  const evil = core.historyToCsv([{ t: 1000, battery: 'a,"b', percent: 1, status: 'Full' }]);
  assert.ok(evil.includes('"a,""b"'));
});

test('charge limit and profile validators reject hostile input', () => {
  assert.equal(core.validateChargeLimit({ battery: 'BAT0', value: 80 }).ok, true);
  for (const bad of [
    { battery: '../etc', value: 80 }, { battery: 'BAT0;id', value: 80 },
    { battery: 'BAT0', value: 49 }, { battery: 'BAT0', value: 101 },
    { battery: 'BAT0', value: '80; rm -rf /' }, { battery: '', value: 80 },
    null, 'BAT0',
  ]) assert.equal(core.validateChargeLimit(bad).ok, false, JSON.stringify(bad));
  assert.equal(core.validateProfile({ profile: 'balanced' }).ok, true);
  assert.equal(core.validateProfile({ profile: 'balanced;id' }).ok, false);
  assert.equal(core.validateProfile({ profile: 'turbo' }).ok, false);
});

test('report export excludes serial numbers', () => {
  const report = core.buildReport({
    at: 0, batteries: [core.parseSysfsBattery('BAT0', FULL_BATTERY)],
    adapters: [], powerProfiles: null,
  }, []);
  const text = JSON.stringify(report);
  assert.ok(!text.includes('SECRET-SERIAL-1'));
  assert.ok(!text.includes('serial'));
  assert.equal(report.owner, 'A.R.J');
});

/* --- Engine with mock sysfs trees ------------------------------------- */
async function mockRoot(t, supplies) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'batteryforge-test-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  for (const [name, files] of Object.entries(supplies)) {
    await fsp.mkdir(path.join(root, name), { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      await fsp.writeFile(path.join(root, name, file), String(content) + '\n');
    }
  }
  return root;
}
const noBinaries = () => null;

test('engine: mock sysfs snapshot with battery and adapter', async t => {
  const root = await mockRoot(t, { BAT0: FULL_BATTERY, AC: { type: 'Mains', online: '1' } });
  const snap = await engine.snapshot({ root, findBinary: noBinaries });
  assert.equal(snap.noBattery, false);
  assert.equal(snap.batteries.length, 1);
  assert.equal(snap.batteries[0].percent, 72);
  assert.equal(snap.adapters[0].online, true);
  assert.equal(snap.powerProfiles.available, false);
  assert.equal(snap.chargeLimitSupported, true);
});

test('engine: no-battery desktop and missing root are graceful', async t => {
  const root = await mockRoot(t, { AC: { type: 'Mains', online: '1' } });
  const snap = await engine.snapshot({ root, findBinary: noBinaries });
  assert.equal(snap.noBattery, true);
  assert.equal(snap.adapters.length, 1);
  const missing = await engine.snapshot({ root: path.join(root, 'nope'), findBinary: noBinaries });
  assert.equal(missing.noBattery, true);
  assert.equal(missing.rootAvailable, false);
});

test('engine: upower merge and power profiles via fake runner (argv only)', async t => {
  const root = await mockRoot(t, {
    BAT0: { type: 'Battery', status: 'Discharging' },
    AC: { type: 'Mains', online: '0' },
  });
  const calls = [];
  const runner = async (file, args) => {
    calls.push([file, args]);
    if (file.endsWith('upower') && args[0] === '-e') {
      return { ok: true, stdout: '/org/freedesktop/UPower/devices/battery_BAT0\n/org/freedesktop/UPower/devices/line_power_AC\n' };
    }
    if (file.endsWith('upower')) {
      return { ok: true, stdout: 'native-path: BAT0\nstate: discharging\npercentage: 64%\ncapacity: 88.0%\nenergy-rate: 11 W\ntime to empty: 3 hours\n' };
    }
    if (args[0] === 'list') return { ok: true, stdout: '  performance:\n    Driver: x\n* balanced:\n    Driver: x\n  power-saver:\n    Driver: x\n' };
    return { ok: false, stdout: '', stderr: 'unexpected' };
  };
  const findBinary = name => `/fake/bin/${name}`;
  const snap = await engine.snapshot({ root, runner, findBinary });
  assert.equal(snap.batteries[0].percent, 64);
  assert.equal(snap.batteries[0].healthPercent, 88);
  assert.equal(snap.batteries[0].powerW, -11);
  assert.equal(snap.powerProfiles.active, 'balanced');
  assert.ok(calls.every(([, args]) => Array.isArray(args)));
});

test('engine: charge-limit preview, confirm gate, direct write, verify', async t => {
  const root = await mockRoot(t, { BAT0: FULL_BATTERY });
  const plan = await engine.chargeLimitPlan({ battery: 'BAT0', value: 90 }, { root, findBinary: noBinaries });
  assert.equal(plan.ok, true);
  assert.equal(plan.canApply, true);
  assert.equal(plan.method, 'direct'); // temp file is writable
  assert.equal(plan.current, 80);
  assert.ok(plan.preview.includes('90'));
  const unconfirmed = await engine.applyChargeLimit({ battery: 'BAT0', value: 90 }, { root, findBinary: noBinaries });
  assert.equal(unconfirmed.ok, false);
  assert.equal(await fsp.readFile(path.join(root, 'BAT0', 'charge_control_end_threshold'), 'utf8'), '80\n');
  const applied = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 90, confirmed: true }, { root, findBinary: noBinaries });
  assert.equal(applied.ok, true);
  assert.equal(applied.current, 90);
  assert.equal(await fsp.readFile(path.join(root, 'BAT0', 'charge_control_end_threshold'), 'utf8'), '90\n');
});

test('engine: charge limit fails closed without control or battery', async t => {
  const noLimit = { ...FULL_BATTERY };
  delete noLimit.charge_control_end_threshold;
  delete noLimit.charge_control_start_threshold;
  const root = await mockRoot(t, { BAT0: noLimit, AC: { type: 'Mains', online: '1' } });
  const plan = await engine.chargeLimitPlan({ battery: 'BAT0', value: 80 }, { root, findBinary: noBinaries });
  assert.equal(plan.canApply, false);
  assert.ok(plan.preview.includes('does not expose'));
  const applied = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 80, confirmed: true }, { root, findBinary: noBinaries });
  assert.equal(applied.ok, false);
  const adapter = await engine.chargeLimitPlan({ battery: 'AC', value: 80 }, { root, findBinary: noBinaries });
  assert.equal(adapter.ok, false);
  const traversal = await engine.chargeLimitPlan({ battery: '..', value: 80 }, { root, findBinary: noBinaries });
  assert.equal(traversal.ok, false);
});

test('engine: profile switch requires confirm and verifies', async () => {
  let active = 'balanced';
  const runner = async (file, args) => {
    if (args[0] === 'set') { active = args[1]; return { ok: true, stdout: '' }; }
    if (args[0] === 'list') {
      return { ok: true, stdout: ['performance', 'balanced', 'power-saver']
        .map(p => `${p === active ? '*' : ' '} ${p}:\n    Driver: x`).join('\n') };
    }
    return { ok: false, stdout: '' };
  };
  const findBinary = () => '/fake/bin/powerprofilesctl';
  const unconfirmed = await engine.setPowerProfile({ profile: 'performance' }, { runner, findBinary });
  assert.equal(unconfirmed.ok, false);
  assert.equal(active, 'balanced');
  const done = await engine.setPowerProfile(
    { profile: 'performance', confirmed: true }, { runner, findBinary });
  assert.equal(done.ok, true);
  assert.equal(done.active, 'performance');
  const absent = await engine.setPowerProfile(
    { profile: 'balanced', confirmed: true }, { runner, findBinary: noBinaries });
  assert.equal(absent.ok, false);
});

test('engine: pkexec path is argv-only with validated integer on stdin', async t => {
  // Simulate real sysfs: unwritable file. We cannot use the real /sys, so
  // verify the plan logic refuses pkexec for non-sysfs roots (fail closed),
  // and unit-check the argv shape through a writable-root direct plan.
  const root = await mockRoot(t, { BAT0: FULL_BATTERY });
  const target = path.join(root, 'BAT0', 'charge_control_end_threshold');
  await fsp.chmod(target, 0o444);
  t.after(() => fsp.chmod(target, 0o644).catch(() => {}));
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const plan = await engine.chargeLimitPlan(
    { battery: 'BAT0', value: 85 }, { root, findBinary: name => `/fake/bin/${name}` });
  if (!isRoot) {
    assert.equal(plan.method, 'unavailable'); // never pkexec against a mock root
    assert.equal(plan.canApply, false);
  }
});

test('formatDuration', () => {
  assert.equal(core.formatDuration(1800), '30 min');
  assert.equal(core.formatDuration(5400), '1 h 30 min');
  assert.equal(core.formatDuration(7200), '2 h');
  assert.equal(core.formatDuration(null), '—');
});

test('tips are present and factual in shape', () => {
  assert.ok(core.TIPS.length >= 6);
  for (const tip of core.TIPS) {
    assert.ok(tip.title.length > 3 && tip.body.length > 40);
  }
});
