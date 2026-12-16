// BatteryForge Rust vs JavaScript history-statistics benchmark by A.R.J.
// Workload: statistics over recorded history samples (the largest data set
// BatteryForge processes; bounded to 5,000 samples in the app). Identical
// input, identical output required. Rust timing includes process spawn and
// stdin transfer, because that is how a helper would actually be used.
// Build first:  cargo build --release --manifest-path rust/Cargo.toml
// Run:          node tools/bench.mjs
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const BIN = new URL('../rust/target/release/batteryforge-history', import.meta.url).pathname;
if (!fs.existsSync(BIN)) {
  console.error('Rust helper not built. Run: cargo build --release --manifest-path rust/Cargo.toml');
  process.exit(2);
}
function synthetic(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const percent = 100 - (i % 101);
    const powerW = i % 3 === 0 ? 24 : -(8 + (i % 17));
    rows.push({ t: 1000 + i * 5000, battery: 'BAT0', percent,
      status: powerW > 0 ? 'Charging' : 'Discharging', powerW, voltageV: 11.5 });
  }
  return rows;
}
function jsStats(rows) {
  const s = core.historyStats(rows);
  return { count: s.count, minPercent: s.minPercent, maxPercent: s.maxPercent,
    avgPercent: s.avgPercent, avgDischargeW: s.avgDischargeW };
}
function rustStats(rows) {
  const input = rows.map(r => `${r.percent},${r.powerW}`).join('\n') + '\n';
  const r = spawnSync(BIN, [], { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(r.stdout.trim());
}
function bench(label, rows, runs) {
  const jsOut = jsStats(rows);
  const rustOut = rustStats(rows);
  const identical = JSON.stringify(jsOut) === JSON.stringify(rustOut);
  let t = performance.now();
  for (let i = 0; i < runs; i++) jsStats(rows);
  const jsMs = (performance.now() - t) / runs;
  t = performance.now();
  for (let i = 0; i < runs; i++) rustStats(rows);
  const rustMs = (performance.now() - t) / runs;
  const result = { label, samples: rows.length, runs, identical,
    jsMsPerRun: +jsMs.toFixed(3), rustMsPerRunInclSpawn: +rustMs.toFixed(3),
    speedupInclSpawn: +(jsMs / rustMs).toFixed(2), output: jsOut };
  console.log(JSON.stringify(result, null, 2));
  return result;
}
const results = [
  bench('typical session (500 samples)', synthetic(500), 200),
  bench('full bounded history (5000 samples, app maximum)', synthetic(5000), 100),
  bench('synthetic beyond cap (100000 samples, never occurs in app)', synthetic(100000), 20),
];
if (results.some(r => !r.identical)) { console.error('OUTPUT MISMATCH'); process.exit(1); }
console.log('All outputs identical between JavaScript and Rust.');
