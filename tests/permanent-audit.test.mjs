/* Permanent-test audit regression tests by A.R.J (2026-12-17, group D):
   filter-before-cap, truncated flags, main-process claim, focus guard. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const engine = require('../engine.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function mockRoot(entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-audit-'));
  for (const [name, files] of Object.entries(entries)) {
    const dir = path.join(root, name);
    await fsp.mkdir(dir, { recursive: true });
    for (const [file, value] of Object.entries(files)) {
      await fsp.writeFile(path.join(dir, file), value + '\n');
    }
  }
  return root;
}
const BAT = { type: 'Battery', status: 'Discharging', capacity: '64',
  charge_control_end_threshold: '80' };

test('battery behind 40 unrelated entries is not sampled away; cap flagged', async () => {
  const entries = {};
  for (let i = 0; i < 40; i++) entries['ZZZ' + i] = { type: 'Mains', online: '1' };
  entries.BAT0 = BAT;
  const root = await mockRoot(entries);
  const r = await engine.readPowerSupply(root);
  assert.equal(r.batteries.length, 1);
  assert.equal(r.batteries[0].name, 'BAT0');
  assert.equal(r.entriesTruncated, true);
  assert.equal(r.entriesTotal, 41);
});

test('concurrent charge-limit + profile: one wins, other busy-refused', async () => {
  const root = await mockRoot({ BAT0: BAT });
  let active = 'balanced';
  let release; const gate = new Promise(r => { release = r; });
  let gated = false;
  const runner = async (file, args) => {
    if (args[0] === 'set') {
      if (!gated) { gated = true; await gate; }
      active = args[1]; return { ok: true, stdout: '' };
    }
    if (args[0] === 'list') return { ok: true, stdout: ['performance', 'balanced', 'power-saver']
      .map(p => `${p === active ? '*' : ' '} ${p}:\n    Driver: x`).join('\n') };
    return { ok: false, stdout: '' };
  };
  const findBinary = () => '/fake/bin/powerprofilesctl';
  const first = engine.setPowerProfile(
    { profile: 'performance', confirmed: true }, { runner, findBinary });
  await sleep(20);
  const busy = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 90, confirmed: true }, { root, findBinary: () => null });
  assert.equal(busy.ok, false);
  assert.equal(busy.busy, true);
  release();
  assert.equal((await first).ok, true);
  const applied = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 90, confirmed: true }, { root, findBinary: () => null });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.current, 90);
});

test('focus preservation: signature guard + focus restore in refresh', () => {
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /signature === lastSnapSignature/);
  assert.match(app, /focusId/);
  assert.match(app, /el\.focus\(\)/);
});
