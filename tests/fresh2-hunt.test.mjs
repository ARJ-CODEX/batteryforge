/* BatteryForge 1.0.3 fresh2 adversarial self-hunt regressions.
   Behavioural where importable (core/engine); main/renderer are
   Electron-bound, so those rows are source assertions, labelled as such. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const engine = require('../engine.js');
const root = new URL('..', import.meta.url).pathname;
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('absent battery: upower present:no is honoured, never present', () => {
  const up = core.parseUpower('native-path: BAT0\npresent: no\npercentage: 55%\nstate: discharging');
  assert.equal(up.present, false);
  const merged = core.mergeUpower(core.parseSysfsBattery('BAT0', { type: 'Battery' }), up);
  assert.equal(merged.present, false);
  // Explicit sysfs present wins over upower.
  const sysfs = core.parseSysfsBattery('BAT0', { type: 'Battery', present: '1' });
  assert.equal(core.mergeUpower(sysfs, up).present, true);
  // Garbage presence/online is unknown, not fabricated absent/offline.
  assert.equal(core.parseSysfsBattery('BAT0', { present: 'banana' }).present, null);
  assert.equal(core.parseSysfsAdapter('AC', { type: 'Mains', online: 'banana' }).online, null);
  assert.equal(core.parseSysfsAdapter('AC', { type: 'Mains', online: '0' }).online, false);
  assert.equal(core.parseUpower('present: maybe').present, null);
});

test('fabricated metrics: zero/over health and stale time estimates rejected', () => {
  assert.equal(core.parseSysfsBattery('BAT0', { type: 'Battery',
    energy_full: '0', energy_full_design: '50000000' }).healthPercent, null);
  assert.equal(core.parseSysfsBattery('BAT0', { type: 'Battery',
    energy_full: '100000000', energy_full_design: '50000000' }).healthPercent, null);
  assert.equal(core.parseUpower('capacity: -5%').healthPercent, null);
  assert.equal(core.parseUpower('capacity: 250%').healthPercent, null);
  const full = core.parseSysfsBattery('BAT0', { type: 'Battery', status: 'Full',
    capacity: '100', time_to_empty_now: '3600', time_to_full_now: '7200' });
  assert.equal(full.timeToEmptySec, null);
  assert.equal(full.timeToFullSec, null);
  const charging = core.parseSysfsBattery('BAT0', { type: 'Battery', status: 'Charging',
    capacity: '50', time_to_empty_now: '3600', time_to_full_now: '1800' });
  assert.equal(charging.timeToEmptySec, null);
  assert.equal(charging.timeToFullSec, 1800);
});

test('crafted history: out-of-range percent and far-future samples rejected', () => {
  assert.equal(core.validateSample({ t: 1700000000000, percent: 250 }), null);
  assert.equal(core.validateSample({ t: 1700000000000, percent: -50 }), null);
  assert.equal(core.validateSample({ t: Date.now() + 10 * 365 * 86400000, percent: 50 }), null);
  const stats = core.historyStats([
    { t: Date.now() + 10 * 365 * 86400000, percent: 1 },
    { t: 1700000000000, percent: 250 },
    { t: 1700000060000, percent: 50 },
  ]);
  assert.equal(stats.count, 1);
  assert.equal(stats.minPercent, 50);
});

test('insights: discontinuity jump and near-zero watts cannot fake rate/runtime', () => {
  const t0 = Date.now() - 3600000;
  const rows = [];
  for (let i = 0; i <= 12; i++) rows.push({ t: t0 + i * 300000, battery: 'BAT0',
    percent: i < 6 ? 90 : 10, status: 'Discharging', powerW: -0.01,
    voltageV: 12, healthPercent: 90 });
  const ins = core.batteryInsights(
    { name: 'BAT0', percent: 10, status: 'Discharging', healthPercent: 90, energyNowWh: 50 }, rows);
  assert.equal(ins.dischargeRatePctPerHour, null);
  assert.equal(ins.equivalentCyclesRecorded, 0);
  assert.equal(ins.runtimeEstimateSec, null); // 50 Wh / 0.01 W is not a fact
  assert.equal(ins.deepestPercentRecorded, 10);
});

test('alerts: duplicate names dedupe, non-array input cannot crash', () => {
  const dup = core.evaluateAlerts({}, [
    { name: 'BAT0', present: true, percent: 5, status: 'Discharging' },
    { name: 'BAT0', present: true, percent: 5, status: 'Discharging' },
  ], {}, 1000);
  assert.equal(dup.events.length, 1);
  assert.deepEqual(core.evaluateAlerts({}, {}, {}, 0), { events: [], state: {} });
  const absent = core.evaluateAlerts({}, [
    { name: 'BAT0', present: false, percent: 5, status: 'Discharging' }], {}, 1000);
  assert.equal(absent.events.length, 0);
});

test('FIFO attribute cannot hang or leak: read returns fast, plan refuses absent', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bf-fifo-'));
  try {
    const bat = path.join(dir, 'BAT0');
    await fsp.mkdir(bat);
    await fsp.writeFile(path.join(bat, 'type'), 'Battery');
    await fsp.writeFile(path.join(bat, 'capacity'), '50');
    await fsp.writeFile(path.join(bat, 'present'), '1');
    execFileSync('mkfifo', [path.join(bat, 'status')]);
    const started = Date.now();
    const supply = await engine.readPowerSupply(dir);
    assert.ok(Date.now() - started < 1000, 'FIFO attribute must be skipped, not opened');
    assert.equal(supply.batteries[0].percent, 50);
    // Absent battery: charge limit refused with explanation.
    await fsp.writeFile(path.join(bat, 'present'), '0');
    await fsp.writeFile(path.join(bat, 'charge_control_end_threshold'), '80');
    const plan = await engine.chargeLimitPlan({ battery: 'BAT0', value: 70 }, { root: dir });
    assert.equal(plan.canApply, false);
    assert.match(plan.preview, /not present/);
  } finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

test('main/renderer source rows: export guard, read-back, full history, footer, dirty baseline', () => {
  const main = read('main.js'); const app = read('app.js'); const css = read('style.css');
  assert.match(main, /exportInFlight/);
  assert.match(main, /History read-back did not match/);
  assert.match(main, /history\.slice\(-core\.HISTORY_MAX\)/);
  assert.match(main, /!st\.isFile\(\)/); // FIFO data file cannot hang startup
  assert.match(app, /exportBusy/);
  assert.match(app, /limitFormBaseline/);
  assert.match(app, /b\.present !== false/);
  assert.ok(!/main\{padding:14px 12px 40px\}/.test(css), 'mobile footer clearance');
  assert.match(css, /main\{padding:14px 12px 128px\}/);
  assert.equal(core.VERSION, '1.0.4');
  assert.equal(JSON.parse(read('package.json')).version, '1.0.4');
  assert.ok(!/By A\.R\.J/.test(read('index.html') + app + read('README.md')));
});
