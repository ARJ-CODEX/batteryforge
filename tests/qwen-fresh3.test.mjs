// Regression tests for Qwen fresh2 findings:
// B1 silent export feedback on Overview, B2 JSON insights claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');

test('B2: JSON export includes per-battery insights from recorded samples', () => {
  const now = Date.now();
  const h = [0, 1, 2, 3].map(i => ({
    t: now - (3 - i) * 600000, battery: 'BAT0', percent: 90 - i * 2,
    status: 'Discharging', powerW: 10, voltageV: 12, healthPercent: 85,
  }));
  const j = core.historyToJson(h);
  assert.ok(Array.isArray(j.insights), 'insights array present');
  assert.equal(j.insights.length, 1);
  const ins = j.insights[0];
  assert.equal(ins.battery, 'BAT0');
  assert.equal(ins.wearPercent, 15);
  assert.equal(ins.healthGrade, 'Good');
  assert.equal(ins.samplesUsed, 4);
  assert.ok(ins.dischargeRatePctPerHour > 0);
  // History does not record energy remaining: runtime stays null, not guessed.
  assert.equal(ins.runtimeEstimateSec, null);
});

test('B2: JSON export insights are per battery and empty history is honest', () => {
  const now = Date.now();
  const mk = (battery, percent) => ({
    t: now, battery, percent, status: 'Charging',
    powerW: null, voltageV: null, healthPercent: null,
  });
  const j = core.historyToJson([mk('BAT0', 50), mk('BAT1', 60)]);
  assert.deepEqual(j.insights.map(i => i.battery).sort(), ['BAT0', 'BAT1']);
  assert.equal(j.insights[0].wearPercent, null);
  assert.deepEqual(core.historyToJson([]).insights, []);
});

test('B1: Overview export buttons report to a visible Overview element', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  // The message element exists inside the Overview view (before Batteries view).
  const overview = html.slice(html.indexOf('id="view-overview"'),
    html.indexOf('id="view-batteries"'));
  assert.ok(overview.includes('id="overviewExportMsg"'),
    'overviewExportMsg inside Overview');
  assert.ok(overview.includes('id="exportCsv"'));
  // Overview buttons must not write feedback to the hidden History message.
  assert.match(app, /\$\('#exportCsv'\)\.addEventListener\('click', \(\) => doExport\('csv', \$\('#overviewExportMsg'\)\)\)/);
  assert.match(app, /\$\('#exportJson'\)\.addEventListener\('click', \(\) => doExport\('json', \$\('#overviewExportMsg'\)\)\)/);
  // History buttons still report in History.
  assert.match(app, /\$\('#exportCsv2'\)\.addEventListener\('click', \(\) => doExport\('csv', \$\('#historyMsg'\)\)\)/);
});
