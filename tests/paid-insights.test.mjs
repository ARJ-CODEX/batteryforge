/* BatteryForge 1.0.4: free insights, full/temperature alerts, A.R.J links,
   and regressions for the self bug-hunt (fake-zero, garbage inputs). */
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
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('insights: rates, wear, projection from recorded history', () => {
  const hist = Array.from({ length: 13 }, (_, i) => ({
    t: 1000000 + i * 600000, battery: 'BAT0', percent: 80 - i * 2,
    status: 'Discharging', powerW: -15, voltageV: 11.5, healthPercent: 85.7,
  }));
  const ins = core.batteryInsights(
    { name: 'BAT0', percent: 56, status: 'Discharging', healthPercent: 85.7, energyNowWh: 30 },
    hist, null);
  assert.equal(ins.wearPercent, 14.3);
  assert.equal(ins.healthGrade, 'Good');
  assert.equal(ins.dischargeRatePctPerHour, 12);
  assert.equal(ins.chargeRatePctPerHour, null);
  assert.equal(ins.projectedPercentIn1h, 44);
  assert.equal(ins.runtimeEstimateSec, 7200);
  assert.equal(ins.equivalentCyclesRecorded, 0.24);
  assert.equal(ins.deepestPercentRecorded, 56);
  assert.equal(ins.dischargeSessionsRecorded, 1);
});

test('insights: unreported/unrecorded is null, never fake zero', () => {
  const ins = core.batteryInsights(
    { name: 'BAT0', percent: null, status: 'Unknown', healthPercent: null }, [], null);
  assert.equal(ins.wearPercent, null);
  assert.equal(ins.healthGrade, null);
  assert.equal(ins.dischargeRatePctPerHour, null);
  assert.equal(ins.projectedPercentIn1h, null);
  assert.equal(ins.runtimeEstimateSec, null);
  assert.equal(ins.deepestPercentRecorded, null);
  // Too-short span cannot fake a rate from one 1% step.
  const short = core.batteryInsights({ name: 'BAT0', percent: 79, status: 'Discharging' }, [
    { t: 1000, battery: 'BAT0', percent: 80, status: 'Discharging' },
    { t: 61000, battery: 'BAT0', percent: 79, status: 'Discharging' },
  ], null);
  assert.equal(short.dischargeRatePctPerHour, null);
  // Other batteries' samples never leak into this battery's insights.
  const other = core.batteryInsights({ name: 'BAT0', percent: 50, status: 'Discharging' },
    Array.from({ length: 13 }, (_, i) => ({
      t: 1000000 + i * 600000, battery: 'BAT1', percent: 80 - i * 2, status: 'Discharging',
    })), null);
  assert.equal(other.samplesUsed, 0);
  assert.equal(other.dischargeRatePctPerHour, null);
});

test('alerts: charged reminder + temperature dedupe, hysteresis, opt-in', () => {
  const cfg = { alertsEnabled: true, cooldownMin: 30, fullAlertEnabled: true,
    fullThreshold: 90, tempAlertEnabled: true, tempThresholdC: 50 };
  const bat = (percent, status, temperatureC) =>
    ({ name: 'BAT0', percent, status, present: true, temperatureC });
  let r = core.evaluateAlerts({}, [bat(95, 'Charging', 55)], cfg, 0);
  assert.deepEqual(r.events.map(e => e.level), ['full', 'temperature']);
  r = core.evaluateAlerts(r.state, [bat(96, 'Charging', 56)], cfg, 60000);
  assert.equal(r.events.length, 0); // dedupe inside cooldown
  // Hysteresis band: 89% / 48C keeps both active without re-firing.
  r = core.evaluateAlerts(r.state, [bat(89, 'Charging', 48)], cfg, 120000);
  assert.equal(r.events.length, 0);
  assert.equal(r.state.BAT0.full.active, true);
  assert.equal(r.state.BAT0.temp.active, true);
  // Recovery re-arms; crossing again alerts again.
  r = core.evaluateAlerts(r.state, [bat(80, 'Discharging', 40)], cfg, 180000);
  assert.equal(r.state.BAT0.full.active, false);
  assert.equal(r.state.BAT0.temp.active, false);
  r = core.evaluateAlerts(r.state, [bat(91, 'Charging', 51)], cfg, 240000);
  assert.deepEqual(r.events.map(e => e.level), ['full', 'temperature']);
  // Opt-in: charged reminder off by default; temperature needs a reading.
  const off = core.evaluateAlerts({}, [bat(100, 'Full', null)],
    { alertsEnabled: true }, 0);
  assert.equal(off.events.length, 0);
  // Master switch silences both.
  const muted = core.evaluateAlerts({}, [bat(95, 'Charging', 60)],
    { ...cfg, alertsEnabled: false }, 0);
  assert.equal(muted.events.length, 0);
});

test('regression: out-of-range capacity is not fake 0% or 100%', () => {
  assert.equal(core.parseSysfsBattery('BAT0', { capacity: '-5' }).percent, null);
  assert.equal(core.parseSysfsBattery('BAT0', { capacity: '250' }).percent, null);
  // Derived percent still works when capacity is garbage.
  const derived = core.parseSysfsBattery('BAT0', {
    capacity: '250', energy_now: '24000000', energy_full: '48000000' });
  assert.equal(derived.percent, 50);
  assert.equal(core.parseUpower('percentage: 250%').percent, null);
});

test('regression: garbage present, comma-decimal upower, merge status', () => {
  assert.equal(core.parseSysfsBattery('BAT0', { present: 'banana' }).present, null); // unknown, not fabricated absent
  assert.equal(core.parseSysfsBattery('BAT0', { present: '1' }).present, true);
  assert.equal(core.parseSysfsBattery('BAT0', {}).present, null);
  assert.equal(core.parseSysfsBattery('BAT0', { present: '0' }).present, false);
  const up = core.parseUpower('energy-rate: 1,5 W\nvoltage: 11,5 V');
  assert.equal(up.energyRateW, null); // never a false 15 W
  assert.equal(up.voltageV, null);
  const merged = core.mergeUpower(
    core.parseSysfsBattery('BAT0', { type: 'Battery' }),
    core.parseUpower('state: discharging\npercentage: 55%\nenergy-rate: 12 W'));
  assert.equal(merged.status, 'Discharging');
  assert.equal(merged.percent, 55);
  assert.equal(merged.powerW, -12);
});

test('regression: crafted history/exports cannot poison or throw', () => {
  const stats = core.historyStats([
    { t: 1000, percent: 50, status: 'Discharging', powerW: -1e9 },
    { t: 2000, percent: 49, status: 'Discharging', powerW: -10 },
  ]);
  assert.equal(stats.avgDischargeW, 10);
  const many = Array.from({ length: 6000 }, (_, i) => ({ t: 1000 + i, percent: 50 }));
  assert.equal(core.appendHistory(many, null, NaN).length, core.HISTORY_MAX);
  assert.equal(core.appendHistory(many, null, -3).length, core.HISTORY_MAX);
  assert.doesNotThrow(() => core.buildReport({ at: 1e20, batteries: [] }, []));
  assert.doesNotThrow(() => core.historyToJson([], NaN));
  const report = core.buildReport({ at: 1000, batteries: [
    { name: 'BAT0', percent: 50, status: 'Discharging', healthPercent: 90, serial: 'X' }] }, []);
  assert.equal(report.version, '1.0.4');
  assert.equal(report.insights[0].wearPercent, 10);
  assert.ok(!JSON.stringify(report).includes('"X"'));
});

test('regression: garbage charge-threshold file is refused', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bf-threshold-'));
  try {
    await fsp.mkdir(path.join(dir, 'BAT0'));
    await fsp.writeFile(path.join(dir, 'BAT0', 'type'), 'Battery');
    await fsp.writeFile(path.join(dir, 'BAT0', 'charge_control_end_threshold'), 'garbage');
    const plan = await engine.chargeLimitPlan({ battery: 'BAT0', value: 80 }, { root: dir });
    assert.equal(plan.canApply, false);
    await fsp.writeFile(path.join(dir, 'BAT0', 'charge_control_end_threshold'), '250');
    const plan2 = await engine.chargeLimitPlan({ battery: 'BAT0', value: 80 }, { root: dir });
    assert.equal(plan2.canApply, false);
  } finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

test('A.R.J links: menu + fixed footer, one visible set, allowlisted IPC', () => {
  const html = read('index.html');
  for (const url of ['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev',
    'https://arj-donate.pages.dev']) {
    assert.equal(html.split(url).length - 1, 2, url); // menu + footer
  }
  assert.equal(html.split('© A.R.J').length - 1, 2);
  assert.match(html, /class="arj-footer"/);
  assert.ok(fs.existsSync(path.join(root, 'arj-home.webp')));
  assert.ok(fs.existsSync(path.join(root, 'arj-donate.webp')));
  const css = read('style.css');
  assert.match(css, /\.arj-footer\{position:fixed/);
  assert.match(css, /body\.drawer-open \.arj-footer\{visibility:hidden\}/);
  assert.match(read('app.js'), /drawer-open/);
  assert.match(read('main.js'), /ARJ_LINKS/);
  assert.ok(!/by A\.R\.J/.test(html + read('app.js') + read('README.md')));
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '1.0.4');
  assert.ok(pkg.build.files.includes('arj-home.webp'));
  assert.ok(pkg.build.files.includes('arj-donate.webp'));
});

test('renderer: insights, range filter, honest alert validation wired', () => {
  const app = read('app.js');
  assert.match(app, /insightCards/);
  assert.match(app, /filteredHistory/);
  assert.match(app, /Nothing was saved/);
  assert.match(read('index.html'), /id="historyRange"/);
  assert.match(read('index.html'), /id="fullThreshold"/);
  assert.match(read('index.html'), /id="tempThresholdC"/);
});
