'use strict';
/* Self-hunt regression tests (2026-12-25): each test pins a bug verified
   against the real source with a probe before fixing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core');
const engine = require('../engine');
const read = f => fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');

test('empty/garbage sysfs attributes are not reported, never 0', () => {
  assert.equal(core.numOrNull(''), null);
  assert.equal(core.numOrNull('  '), null);
  assert.equal(core.numOrNull([]), null);
  assert.equal(core.numOrNull([5]), null);
  assert.equal(core.numOrNull('0x10'), null);
  assert.equal(core.numOrNull('1e3'), null);
  const b = core.parseSysfsBattery('BAT0', { type: 'Battery', present: '1',
    status: 'Discharging', capacity: '', voltage_now: '', cycle_count: '',
    temp: '', charge_control_end_threshold: '' });
  assert.equal(b.percent, null); // not a false 0% critical battery
  assert.equal(b.voltageV, null);
  assert.equal(b.cycleCount, null);
  assert.equal(b.temperatureC, null);
  assert.equal(b.chargeLimitEnd, null);
  assert.equal(b.chargeLimitFile, null);
});

test('implausible firmware values are not displayed as fact', () => {
  const b = core.parseSysfsBattery('BAT0', { type: 'Battery',
    status: 'Not charging', capacity: '80', power_now: '5000000',
    voltage_now: '-12000000', cycle_count: '-3', temp: '25000',
    energy_now: '-5000000', energy_full: '50000000', energy_full_design: '-1',
    time_to_empty_now: '0', charge_control_end_threshold: '250' });
  assert.equal(b.powerW, null); // not labelled "charging"
  assert.equal(b.voltageV, null);
  assert.equal(b.cycleCount, null);
  assert.equal(b.temperatureC, null);
  assert.equal(b.healthPercent, null);
  assert.equal(b.timeToEmptySec, null); // kernel 0 = unknown
  assert.equal(b.chargeLimitEnd, null);
  const u = core.parseSysfsBattery('BAT0', { type: 'Battery', status: 'Unknown',
    capacity: '80', power_now: '5000000' });
  assert.equal(u.powerW, null);
});

test('strict integers: 80.9 and 0x50 do not become 80', () => {
  assert.equal(core.validateChargeLimit({ battery: 'BAT0', value: 80.9 }).ok, false);
  assert.equal(core.validateChargeLimit({ battery: 'BAT0', value: '0x50' }).ok, false);
  assert.equal(core.validateChargeLimit({ battery: 'BAT0', value: 80 }).ok, true);
  const s = core.validateSettings({ lowThreshold: '0x10', cooldownMin: 10.9 });
  assert.equal(s.lowThreshold, 20);
  assert.equal(s.cooldownMin, 30);
});

test('CSV formula injection is neutralised, negative watts stay numeric', () => {
  const csv = core.historyToCsv([{ t: 1700000000000, battery: '=2+5+cmd',
    percent: 50, status: 'Full', powerW: -12 }]);
  assert.ok(csv.includes("'=2+5+cmd"), csv);
  assert.ok(csv.includes(',-12,'), csv);
  for (const name of ['+cmd', '-cmd', '@cmd']) {
    const out = core.historyToCsv([{ t: 1700000000000, battery: name, percent: 1 }]);
    assert.ok(out.includes("'" + name), out);
  }
  // Tab-prefixed names are trimmed to inert text by validateSample.
  const tabbed = core.historyToCsv([{ t: 1700000000000, battery: '\t=cmd', percent: 1 }]);
  assert.ok(tabbed.includes("'=cmd"), tabbed);
});

test('crafted history cannot crash export or poison stats', () => {
  assert.equal(core.validateSample({ t: 1e20, percent: 50 }), null);
  assert.doesNotThrow(() => core.historyToCsv([{ t: 1e20, percent: 50 }]));
  const s = core.validateSample({ t: 1700000000000, percent: 50,
    powerW: 1e30, voltageV: 1e30, healthPercent: 1e30 });
  assert.equal(s.powerW, null);
  assert.equal(s.voltageV, null);
  assert.equal(s.healthPercent, null);
  const stats = core.historyStats([{ t: 3000, percent: 30 }, { t: 1000, percent: 10 }]);
  assert.equal(stats.firstAt, 1000);
  assert.equal(stats.lastAt, 3000);
});

test('string caps never leave a lone surrogate', () => {
  const out = core.strOrNull('a'.repeat(127) + '\u{1F600}x', 128);
  assert.equal([...out].length, 128);
  assert.ok(!/[\uD800-\uDBFF]$/.test(out));
});

test('power profiles dedupe; upower native-path cannot traverse', () => {
  const parsed = core.parsePowerProfiles(
    '* balanced:\n Driver: a\n  balanced:\n Driver: b\n* performance:\n Driver: c\n');
  assert.deepEqual(parsed.profiles.map(p => p.name), ['balanced', 'performance']);
  assert.equal(parsed.active, 'balanced');
  assert.equal(core.parseUpower('native-path: ../../etc/passwd\npercentage: 50%').nativePath, null);
  assert.equal(core.parseUpower('native-path: BAT0\npercentage: 50%').nativePath, 'BAT0');
});

test('spawn: UTF-8 split across chunks survives; LD_PRELOAD/PATH do not leak', async () => {
  const script = "process.stdout.write(Buffer.from([0xE2]));" +
    "setTimeout(()=>{process.stdout.write(Buffer.from([0x82,0xAC]));" +
    "console.log(' LD='+(process.env.LD_PRELOAD||'none')+' PATH='+process.env.PATH)},50)";
  process.env.LD_PRELOAD = '/tmp/evil.so';
  try {
    const r = await engine.realRunner(process.execPath, ['-e', script], { timeoutMs: 5000 });
    assert.ok(r.stdout.startsWith('€'), JSON.stringify(r.stdout));
    assert.ok(r.stdout.includes('LD=none'), r.stdout);
    assert.ok(r.stdout.includes('PATH=/usr/bin:'), r.stdout);
  } finally { delete process.env.LD_PRELOAD; }
});

test('spawn: stderr overflow fails honestly instead of silent truncation', async () => {
  const r = await engine.realRunner(process.execPath,
    ['-e', "process.stderr.write('x'.repeat(400000))"], { timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.match(r.error, /exceeded/);
});

test('findBinary ignores inherited PATH (fake pkexec cannot hijack)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-hijack-'));
  const fake = path.join(dir, 'pkexec');
  fs.writeFileSync(fake, '#!/bin/sh\necho pwned\n');
  fs.chmodSync(fake, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = dir + ':/usr/bin';
  try {
    const found = engine.findBinary('pkexec');
    assert.notEqual(found, fake);
    if (found) assert.ok(engine.SYSTEM_DIRS.includes(path.dirname(found)), found);
  } finally { process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }); }
  // Group/world-writable or non-root binaries are never trusted.
  const writable = path.join(os.tmpdir(), 'bf-writable-' + process.pid);
  fs.writeFileSync(writable, 'x'); fs.chmodSync(writable, 0o777);
  assert.equal(engine.isTrustedBinary(writable), false);
  fs.unlinkSync(writable);
});

test('upower failure is reported as unavailable, not empty-but-healthy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-root-'));
  const snap = await engine.snapshot({ root,
    findBinary: n => '/fake/' + n,
    runner: async () => ({ ok: false, code: 1, stdout: '', stderr: 'boom', error: 'x' }) });
  assert.equal(snap.upowerAvailable, false);
  assert.equal(snap.upowerError, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('main: IPC sender guard, serialized read-back saves, corrupt preservation, atomic export', () => {
  const main = read('main.js');
  assert.match(main, /Refused IPC from an unexpected sender/);
  assert.match(main, /settingsSaveChain/);
  assert.match(main, /Settings read-back did not match/);
  assert.match(main, /\.corrupt-/);
  assert.match(main, /Export read-back did not match/);
  assert.match(main, /historySaveChain/);
  assert.match(main, /setPermissionRequestHandler/);
  assert.match(main, /will-attach-webview/);
});

test('renderer: refresh coalescing, modal trap/single, plan invalidation, error honesty', () => {
  const app = read('app.js');
  assert.match(app, /refreshInFlight/);
  assert.match(app, /refreshHadError/);
  assert.match(app, /if \(modalResolve\) return Promise\.resolve\(false\)/);
  assert.match(app, /Modal focus trap/);
  assert.match(app, /invalidatePlan/);
  assert.match(app, /captureDirtyFormValues/);
  assert.match(app, /Settings were not saved/);
  const html = read('index.html');
  assert.match(html, /object-src 'none'/);
  assert.match(html, /base-uri 'none'/);
  assert.match(html, /form-action 'none'/);
});
