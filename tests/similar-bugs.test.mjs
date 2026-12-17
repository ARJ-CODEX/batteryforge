/* Similar-bugs regression tests by A.R.J (GameBoostForge MiniMax patterns,
   2026-12-17): spawn wrapper must settle and reap grandchildren, CSP must
   not block bar widths, sysfs paths must not escape via symlinks, and a
   deferred history save must never be silently dropped. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const engine = require('../engine.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const noBinaries = () => null;

// Shell leader exits at once; the sleep grandchild stays in its process
// group holding the stdout pipe -- the exact hang/orphan shape.
const GRANDCHILD = 'sleep 30 & echo grandchild:$!; exit 0';
const STUBBORN = "trap '' TERM; (trap '' TERM; exec sleep 30) & echo grandchild:$!; wait";
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function assertDead(pid) {
  for (let i = 0; i < 40; i++) {
    try { process.kill(pid, 0); } catch { return; }
    await sleep(50);
  }
  assert.fail(`grandchild ${pid} is still alive (orphaned)`);
}
function grandchildPid(out) {
  const m = /grandchild:(\d+)/.exec(out || '');
  assert.ok(m, `expected grandchild pid in output: ${out}`);
  return Number(m[1]);
}

test('spawn: grandchild holding the pipe cannot hang the wrapper or survive it', async () => {
  const started = Date.now();
  const res = await engine.realRunner('/bin/sh', ['-c', GRANDCHILD], { timeoutMs: 10000 });
  assert.ok(Date.now() - started < 3000, 'wrapper must settle on exit, not wait for pipe close');
  assert.equal(res.ok, true);
  await assertDead(grandchildPid(res.stdout));
});

test('spawn: timeout kills the whole group even when SIGTERM is ignored', async () => {
  const started = Date.now();
  const res = await engine.realRunner('/bin/sh', ['-c', STUBBORN], { timeoutMs: 1500 });
  assert.ok(Date.now() - started < 6000, 'timeout path must be bounded');
  assert.equal(res.ok, false);
  assert.match(res.error, /timed out/);
  await assertDead(grandchildPid(res.stdout));
});

test('spawn: killAllChildren reaps the whole group and settles the wrapper', async () => {
  const pending = engine.realRunner('/bin/sh', ['-c', STUBBORN], { timeoutMs: 30000 });
  await sleep(1500);
  engine.killAllChildren();
  const res = await pending;
  await assertDead(grandchildPid(res.stdout));
});

test('spawn: stdin still reaches the child (pkexec tee shape), ENOENT fails closed', async () => {
  const echo = await engine.realRunner(process.execPath,
    ['-e', 'process.stdin.pipe(process.stdout)'], { timeoutMs: 5000, input: '80\n' });
  assert.equal(echo.ok, true);
  assert.equal(echo.stdout, '80\n');
  const missing = await engine.realRunner('batteryforge-no-such-tool-xyz', [], { timeoutMs: 5000 });
  assert.equal(missing.ok, false);
});

test('CSP: style-src self, no inline style attributes, bars via CSSOM', () => {
  const index = read('index.html');
  assert.match(index, /style-src 'self'/);
  assert.doesNotMatch(index, /unsafe-inline/);
  for (const f of ['app.js', 'index.html', 'guide.js']) {
    assert.doesNotMatch(read(f), /style\s*=\s*["']/, `${f} must not use inline style attributes (blocked by CSP)`);
  }
  assert.match(read('app.js'), /data-bar-pct/);
  assert.match(read('app.js'), /applyBarWidths/);
  assert.match(read('app.js'), /el\.style\.width/);
});

async function tempDirs(t) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'batteryforge-similar-'));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const supplyRoot = path.join(base, 'supply');
  const outside = path.join(base, 'outside');
  await fsp.mkdir(supplyRoot); await fsp.mkdir(outside);
  return { base, supplyRoot, outside };
}

test('path guard: symlinked battery directory escaping the root is refused', async t => {
  const { supplyRoot, outside } = await tempDirs(t);
  await fsp.writeFile(path.join(outside, 'type'), 'Battery\n');
  await fsp.writeFile(path.join(outside, 'capacity'), '55\n');
  await fsp.writeFile(path.join(outside, 'charge_control_end_threshold'), '80\n');
  await fsp.symlink(outside, path.join(supplyRoot, 'BAT0'));
  await fsp.symlink('/proc', path.join(supplyRoot, 'BAT1'));
  const snap = await engine.snapshot({ root: supplyRoot, findBinary: noBinaries });
  assert.equal(snap.batteries.length, 0, 'symlinked supplies outside the root are not read');
  const plan = await engine.chargeLimitPlan(
    { battery: 'BAT0', value: 90 }, { root: supplyRoot, findBinary: noBinaries });
  assert.equal(plan.ok, false);
  const applied = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 90, confirmed: true },
    { root: supplyRoot, findBinary: noBinaries });
  assert.equal(applied.ok, false);
  assert.equal(await fsp.readFile(path.join(outside, 'charge_control_end_threshold'), 'utf8'), '80\n',
    'the outside file must never be written through the symlink');
});

test('path guard: symlinked threshold file cannot redirect the write', async t => {
  const { supplyRoot, outside } = await tempDirs(t);
  const bat = path.join(supplyRoot, 'BAT0');
  await fsp.mkdir(bat);
  await fsp.writeFile(path.join(bat, 'type'), 'Battery\n');
  await fsp.writeFile(path.join(bat, 'capacity'), '55\n');
  const victim = path.join(outside, 'victim.txt');
  await fsp.writeFile(victim, '80\n');
  await fsp.symlink(victim, path.join(bat, 'charge_control_end_threshold'));
  const plan = await engine.chargeLimitPlan(
    { battery: 'BAT0', value: 90 }, { root: supplyRoot, findBinary: noBinaries });
  assert.equal(plan.canApply, false);
  const applied = await engine.applyChargeLimit(
    { battery: 'BAT0', value: 90, confirmed: true },
    { root: supplyRoot, findBinary: noBinaries });
  assert.equal(applied.ok, false);
  assert.equal(await fsp.readFile(victim, 'utf8'), '80\n');
});

test('path guard: traversal names are refused before any path is built', async t => {
  const { supplyRoot } = await tempDirs(t);
  for (const battery of ['..', '../outside', 'BAT0/../../etc', '/proc', 'BAT0/x']) {
    const plan = await engine.chargeLimitPlan(
      { battery, value: 90 }, { root: supplyRoot, findBinary: noBinaries });
    assert.equal(plan.ok, false, battery);
  }
});

test('deferred history save: no unref trap, before-quit flushes synchronously', () => {
  const main = read('main.js');
  assert.doesNotMatch(main, /\.unref\(\)/);
  assert.doesNotMatch(read('engine.js'), /\.unref\(\)/);
  assert.match(main, /saveJsonAtomicSync\(historyPath\(\), history\)/);
  assert.match(main, /flag: 'wx'/);
  assert.doesNotMatch(main, /input\.(filePath|path)/);
});
