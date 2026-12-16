/* BatteryForge simulation by A.R.J. Drives a mock sysfs battery through
   discharge, low/critical alerts, charging, charge-limit change, profile
   switch, history recording/export, and the no-battery desktop case.
   Run 3x by the release checklist; each run must pass every check. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const engine = require('../engine.js');

let checks = 0;
let failures = 0;
function check(name, cond, detail = '') {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
}

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'batteryforge-sim-'));
const batDir = path.join(root, 'BAT0');
const acDir = path.join(root, 'AC');
await fsp.mkdir(batDir, { recursive: true });
await fsp.mkdir(acDir, { recursive: true });

const DESIGN_WH = 56;
const FULL_WH = 48; // health 85.7%
async function writeBattery({ percent, status, powerW }) {
  const energyNow = Math.round((FULL_WH * percent / 100) * 1e6);
  const files = {
    type: 'Battery', present: '1', status, capacity: String(percent),
    capacity_level: percent <= 10 ? 'Critical' : percent <= 20 ? 'Low' : 'Normal',
    health: 'Good', cycle_count: '214',
    voltage_now: String(Math.round((10.8 + percent / 100 * 1.9) * 1e6)),
    voltage_min_design: '10800000',
    current_now: String(Math.round(Math.abs(powerW) / 11.5 * 1e6)),
    power_now: String(Math.round(Math.abs(powerW) * 1e6)),
    energy_now: String(energyNow),
    energy_full: String(FULL_WH * 1e6),
    energy_full_design: String(DESIGN_WH * 1e6),
    temp: '305', manufacturer: 'A.R.J Cells', model_name: 'BF-56',
    serial_number: 'SIM-SERIAL', technology: 'Li-ion',
    charge_control_start_threshold: '75',
    charge_control_end_threshold: await fsp.readFile(
      path.join(batDir, 'charge_control_end_threshold'), 'utf8').catch(() => '100'),
  };
  for (const [k, v] of Object.entries(files)) {
    await fsp.writeFile(path.join(batDir, k), String(v).trim() + '\n');
  }
  await fsp.writeFile(path.join(acDir, 'type'), 'Mains\n');
  await fsp.writeFile(path.join(acDir, 'online'), status === 'Charging' ? '1\n' : '0\n');
}

const noBinaries = () => null;
const settings = core.validateSettings({ lowThreshold: 20, criticalThreshold: 10, cooldownMin: 30 });
let alertState = {};
let history = [];
let now = Date.now() - 4 * 3600 * 1000;
const allEvents = [];

async function step(percent, status, powerW, advanceMin = 10) {
  now += advanceMin * 60000;
  await writeBattery({ percent, status, powerW });
  const snap = await engine.snapshot({ root, findBinary: noBinaries });
  const b = snap.batteries[0];
  const { events, state } = core.evaluateAlerts(alertState, snap.batteries, settings, now);
  alertState = state;
  allEvents.push(...events.map(e => ({ ...e, percent })));
  history = core.appendHistory(history, {
    t: now, battery: b.name, percent: b.percent, status: b.status,
    powerW: b.powerW, voltageV: b.voltageV, healthPercent: b.healthPercent,
  });
  return { snap, b, events };
}

try {
  // Discharge from 90% to critical at ~14 W.
  let r = await step(90, 'Discharging', 14);
  check('discharge start: percent/health/power', r.b.percent === 90 &&
    r.b.healthPercent === 85.7 && r.b.powerW === -14,
    `${r.b.percent}% health ${r.b.healthPercent}% ${r.b.powerW} W`);
  check('time estimate plausible at 90%', r.b.timeToEmptySec > 9000 && r.b.timeToEmptySec < 13000,
    core.formatDuration(r.b.timeToEmptySec));
  for (const p of [75, 60, 45, 30]) r = await step(p, 'Discharging', 14);
  check('no alerts above low threshold', allEvents.length === 0);
  r = await step(20, 'Discharging', 14);
  check('low alert at 20%', r.events.length === 1 && r.events[0].level === 'low');
  r = await step(18, 'Discharging', 14);
  check('cooldown silences repeat low alert', r.events.length === 0);
  r = await step(10, 'Discharging', 15);
  check('critical alert breaks cooldown at 10%',
    r.events.length === 1 && r.events[0].level === 'critical');
  r = await step(8, 'Discharging', 15);
  check('critical repeat silenced inside cooldown', r.events.length === 0);

  // Plug in and charge back up at 30 W.
  r = await step(8, 'Charging', 30);
  check('charging: positive power, AC online, alerts re-armed',
    r.b.powerW === 30 && r.snap.adapters[0].online === true &&
    alertState.BAT0.level === 'ok' && r.events.length === 0);
  check('time until full plausible at 8%', r.b.timeToFullSec > 4000 && r.b.timeToFullSec < 6500,
    core.formatDuration(r.b.timeToFullSec));
  for (const p of [35, 60, 80]) r = await step(p, 'Charging', 30);
  r = await step(100, 'Full', 0);
  check('full: status and zero power', r.b.status === 'Full' && r.b.powerW === 0);
  check('exactly two alert events across the whole cycle', allEvents.length === 2,
    allEvents.map(e => `${e.level}@${e.percent}%`).join(', '));

  // History + export.
  const stats = core.historyStats(history);
  check('history recorded every step', stats.count === 14, `${stats.count} samples`);
  check('history stats sane', stats.minPercent === 8 && stats.maxPercent === 100 &&
    stats.avgDischargeW > 13 && stats.avgDischargeW < 16,
    `range ${stats.minPercent}-${stats.maxPercent}% avg discharge ${stats.avgDischargeW} W`);
  const csv = core.historyToCsv(history);
  check('CSV export shape', csv.trim().split('\n').length === 15 && !csv.includes('SIM-SERIAL'));
  const json = core.historyToJson(history);
  check('JSON export shape', json.samples.length === 14 && json.stats.count === 14);
  const report = core.buildReport(r.snap, history);
  check('report export has no serial', !JSON.stringify(report).includes('SIM-SERIAL'));

  // Charge limit: preview -> confirm -> verify, on the mock sysfs.
  const plan = await engine.chargeLimitPlan({ battery: 'BAT0', value: 80 }, { root, findBinary: noBinaries });
  check('charge-limit preview', plan.canApply && plan.current === 100 && plan.preview.includes('80'));
  const refused = await engine.applyChargeLimit({ battery: 'BAT0', value: 80 }, { root, findBinary: noBinaries });
  check('unconfirmed charge-limit change refused', refused.ok === false);
  const applied = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 80, confirmed: true }, { root, findBinary: noBinaries });
  check('confirmed charge-limit change applied and verified',
    applied.ok === true && applied.current === 80);
  r = await step(80, 'Not charging', 0);
  check('snapshot reflects new limit', r.b.chargeLimitEnd === 80);

  // Power profile switch through a fake powerprofilesctl.
  let active = 'balanced';
  const runner = async (file, args) => {
    if (args[0] === 'set') { active = args[1]; return { ok: true, stdout: '' }; }
    if (args[0] === 'list') return { ok: true, stdout:
      ['performance', 'balanced', 'power-saver']
        .map(p => `${p === active ? '*' : ' '} ${p}:\n    Driver: sim`).join('\n') };
    return { ok: false, stdout: '' };
  };
  const findBinary = () => '/fake/bin/powerprofilesctl';
  const profSnap = await engine.snapshot({ root, runner, findBinary });
  check('profile info from powerprofilesctl', profSnap.powerProfiles.active === 'balanced' &&
    profSnap.powerProfiles.profiles.length === 3);
  const switched = await engine.setPowerProfile(
    { profile: 'power-saver', confirmed: true }, { runner, findBinary });
  check('profile switch verified', switched.ok && switched.active === 'power-saver');

  // No-battery desktop.
  const deskRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'batteryforge-desk-'));
  try {
    await fsp.mkdir(path.join(deskRoot, 'AC'));
    await fsp.writeFile(path.join(deskRoot, 'AC', 'type'), 'Mains\n');
    await fsp.writeFile(path.join(deskRoot, 'AC', 'online'), '1\n');
    const desk = await engine.snapshot({ root: deskRoot, findBinary: noBinaries });
    check('no-battery desktop handled gracefully',
      desk.noBattery === true && desk.batteries.length === 0 && desk.adapters[0].online === true);
    const deskPlan = await engine.chargeLimitPlan(
      { battery: 'BAT0', value: 80 }, { root: deskRoot, findBinary: noBinaries });
    check('charge limit on absent battery fails closed', deskPlan.ok === false);
  } finally {
    await fsp.rm(deskRoot, { recursive: true, force: true });
  }

  // Real host snapshot (this machine may have no battery — either is fine).
  const host = await engine.snapshot();
  check('real host snapshot does not throw', typeof host.noBattery === 'boolean',
    host.noBattery ? 'host has no battery (expected in container)' :
      `host batteries: ${host.batteries.map(b => `${b.name} ${b.percent}%`).join(', ')}`);
  check('no child processes left running', engine.activeChildren() === 0);
} finally {
  await fsp.rm(root, { recursive: true, force: true });
}

console.log(failures ? `\nSimulation: ${failures}/${checks} FAILURES`
  : `\nSimulation: all ${checks} checks passed`);
process.exit(failures ? 1 : 0);
