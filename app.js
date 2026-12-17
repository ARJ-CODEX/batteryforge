'use strict';
/* BatteryForge renderer by A.R.J. All dynamic text is escaped; the only
   bridge to the system is window.batteryForge from the preload script. */
const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
const esc = v => String(v === null || v === undefined ? '' : v)
  .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dash = v => (v === null || v === undefined || v === '' ? 'not reported' : esc(v));
const fmtDur = sec => {
  if (sec === null || sec === undefined) return '—';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60); const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
const fmtW = w => (w === null || w === undefined ? '—' : `${w > 0 ? '+' : ''}${Number(w).toFixed(1)} W`);

let snap = null;
let settings = { refreshSec: 5, lowThreshold: 20, criticalThreshold: 10, cooldownMin: 30,
  alertsEnabled: true, recordHistory: true, reducedMotion: false };
let paused = false;
let timer = null;
let currentView = 'overview';
const viewStack = [];
let lastPlan = null;

const TIPS = [
  ['Heat is the main enemy', 'Lithium-ion batteries age faster when hot. Keep vents clear, avoid charging under blankets or in direct sun, and pause heavy work if the base feels hot.'],
  ['Partial charge is fine', 'Modern lithium-ion cells do not need full discharge cycles. Short top-ups do not harm them; deep discharge to 0% adds wear, so plug in before the battery is empty when you can.'],
  ['Charge limits help desk use', 'If the laptop mostly stays plugged in, a charge limit around 80% (where the hardware exposes one) reduces time spent at maximum voltage, which slows calendar aging.'],
  ['Health below 80% is noticeable', 'Health here is full-charge capacity divided by design capacity. Below roughly 80%, runtime loss becomes obvious and replacement is worth considering.'],
  ['Power profile trades speed for time', 'Power Saver caps performance to extend runtime; Performance does the opposite. Balanced is the right default for most work.'],
  ['Storage charge', 'For storage of weeks or more, leave the battery near 40–60% in a cool place rather than full or empty.'],
  ['Watch the discharge rate', 'A sudden jump in watts while idle usually means a background task. Check the History view trend before blaming the battery.'],
  ['Cycle count context', 'One cycle is a full 100% of discharge in total, not one plug-in. Many laptop batteries are rated for several hundred cycles before health drops near 80%.'],
];

/* --- Navigation -------------------------------------------------------- */
function showView(name, push = true) {
  if (push && name !== currentView) viewStack.push(currentView);
  currentView = name;
  $$('.view').forEach(v => { v.hidden = v.id !== `view-${name}`; });
  $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === name));
  $('#backBtn').disabled = viewStack.length === 0;
  closeDrawer();
  if (snap) renderView(name);
  if (name === 'history' || name === 'overview') drawCharts();
}
function renderView(name) {
  if (name === 'overview') renderOverview();
  else if (name === 'batteries') renderBatteries();
  else if (name === 'history') renderHistory();
  else if (name === 'alerts') renderAlerts();
}
function openDrawer() {
  $('#drawer').hidden = false; $('#scrim').hidden = false;
  $('#hamburger').setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  $('#drawer').hidden = true; $('#scrim').hidden = true;
  $('#hamburger').setAttribute('aria-expanded', 'false');
}

/* --- Confirm modal ----------------------------------------------------- */
let modalResolve = null;
function confirmModal(title, body, confirmLabel = 'Confirm') {
  $('#modalTitle').textContent = title;
  $('#modalBody').textContent = body;
  $('#modalConfirm').textContent = confirmLabel;
  $('#modalScrim').hidden = false;
  $('#modalCancel').focus();
  return new Promise(resolve => { modalResolve = resolve; });
}
function closeModal(result) {
  $('#modalScrim').hidden = true;
  if (modalResolve) { modalResolve(result); modalResolve = null; }
}

/* --- Rendering --------------------------------------------------------- */
function primaryBattery() {
  if (!snap || !snap.batteries.length) return null;
  return snap.batteries.find(b => b.present) || snap.batteries[0];
}
function timeLine(b) {
  if (!b) return '';
  if (b.status === 'Discharging' && b.timeToEmptySec !== null) return `${fmtDur(b.timeToEmptySec)} remaining (estimate)`;
  if (b.status === 'Charging' && b.timeToFullSec !== null) return `${fmtDur(b.timeToFullSec)} until full (estimate)`;
  if (b.status === 'Full') return 'Fully charged';
  return 'Time estimate not available yet';
}
/* Bar widths are set through CSSOM, never inline style attributes:
   the CSP is style-src 'self', which blocks inline width styles in markup
   (the bar would render at full width), while CSSOM assignments apply. */
function applyBarWidths() {
  document.querySelectorAll('[data-bar-pct]').forEach(el => {
    const pct = Math.max(0, Math.min(100, Number(el.dataset.barPct) || 0));
    el.style.width = pct + '%';
  });
}
function card(label, value, sub, red = false, barPct = null) {
  return `<div class="card"><div class="label">${esc(label)}</div>
    <div class="value${red ? ' red' : ''}">${esc(value)}</div>
    <div class="sub">${esc(sub || '')}</div>
    ${barPct === null ? '' : `<div class="bar${red ? ' hot' : ''}"><i data-bar-pct="${Math.max(0, Math.min(100, barPct))}"></i></div>`}
  </div>`;
}

function renderOverview() {
  const b = primaryBattery();
  $('#noBattery').hidden = !!b;
  const arc = $('#gaugeArc');
  const circumference = 578;
  if (b && b.percent !== null) {
    arc.style.strokeDashoffset = String(circumference * (1 - b.percent / 100));
    arc.className.baseVal = 'gauge-arc' + (b.percent <= settings.lowThreshold && b.status === 'Discharging'
      ? ' low' : b.status === 'Charging' ? ' charging' : '');
    $('#gaugePercent').textContent = `${b.percent}%`;
    $('#gaugeStatus').textContent = b.status;
    $('#gaugeTime').textContent = timeLine(b);
    $('#gaugeName').textContent = `${b.name}${b.model ? ' · ' + b.model : ''} · source: ${b.source}`;
  } else {
    arc.style.strokeDashoffset = String(circumference);
    $('#gaugePercent').textContent = '—';
    $('#gaugeStatus').textContent = b ? b.status : 'No battery';
    $('#gaugeTime').textContent = b ? 'Charge percentage not reported' : 'Desktop system';
    $('#gaugeName').textContent = b ? b.name : '';
  }
  const cards = [];
  if (b) {
    cards.push(card('Charge', b.percent === null ? '—' : `${b.percent}%`, b.status,
      b.percent !== null && b.percent <= settings.lowThreshold && b.status === 'Discharging', b.percent));
    cards.push(card('Power rate', fmtW(b.powerW),
      b.powerW === null ? 'not reported' : b.powerW < 0 ? 'discharging' : b.powerW > 0 ? 'charging' : 'idle'));
    cards.push(card('Health', b.healthPercent === null ? '—' : `${b.healthPercent}%`,
      b.healthPercent === null ? 'design capacity not reported' : 'full vs design capacity',
      b.healthPercent !== null && b.healthPercent < 80, b.healthPercent));
    cards.push(card('Voltage', b.voltageV === null ? '—' : `${b.voltageV} V`,
      b.voltageMinDesignV === null ? '' : `design minimum ${b.voltageMinDesignV} V`));
    cards.push(card('Cycles', b.cycleCount === null ? '—' : String(b.cycleCount),
      b.cycleCount === null ? 'not reported by firmware' : 'full-equivalent cycles'));
    cards.push(card('Time', b.status === 'Charging' ? fmtDur(b.timeToFullSec) : fmtDur(b.timeToEmptySec),
      b.status === 'Charging' ? 'until full (estimate)' : 'remaining (estimate)'));
    if (b.chargeLimitEnd !== null) {
      cards.push(card('Charge limit', `${b.chargeLimitEnd}%`, 'charging stops near here', false, b.chargeLimitEnd));
    }
    if (b.temperatureC !== null) {
      cards.push(card('Temperature', `${b.temperatureC} °C`, b.temperatureC >= 45 ? 'warm — check airflow' : 'normal range',
        b.temperatureC >= 45));
    }
  } else {
    cards.push(card('Battery', 'None', 'no battery reported by this system'));
    const online = (snap.adapters || []).some(a => a.online);
    cards.push(card('AC power', online ? 'Online' : '—', online ? 'mains adapter connected' : 'no online adapter reported'));
  }
  $('#statCards').innerHTML = cards.join('');
  applyBarWidths();

  const adapters = snap.adapters || [];
  $('#adapterSummary').innerHTML = adapters.length
    ? adapters.map(a => `<div class="kv"><div><span>${esc(a.name)} (${esc(a.type)})</span>
        <b>${a.online === null ? 'state not reported' : a.online ? 'Online' : 'Offline'}</b></div></div>`).join('')
    : '<p class="muted">No AC adapter reported.</p>';

  const pp = snap.powerProfiles || { available: false, profiles: [] };
  $('#profileSummary').innerHTML = pp.available
    ? `<p>Active profile: <span class="pill">${esc(pp.active || 'unknown')}</span></p>
       <p class="muted small">Available: ${pp.profiles.map(p => esc(p.name)).join(', ')}</p>`
    : '<p class="muted">powerprofilesctl is not available on this system, so profiles cannot be shown or switched here.</p>';

  $('#sysLine').textContent =
    `Updated ${new Date(snap.at).toLocaleTimeString('en-US')} · ` +
    `${snap.batteries.length} batter${snap.batteries.length === 1 ? 'y' : 'ies'} · ` +
    `upower ${snap.upowerAvailable ? 'available' : 'not installed'} · ` +
    `history ${snap.historyCount}/${snap.historyMax} samples`;
  $('#sourceNote').textContent = snap.noBattery ? 'No battery on this system' : 'Source: sysfs' + (snap.upowerAvailable ? ' + upower' : '');
  if (snap.entriesTruncated || snap.upowerTruncated) {
    $('#sourceNote').textContent += ' · device list truncated' +
      (snap.entriesTruncated ? ` (${snap.entriesTotal} power-supply entries)` : '') +
      (snap.upowerTruncated ? ` (upower: ${snap.upowerTotal} batteries)` : '');
  }
  $('#chartNote').textContent = snap.history && snap.history.length
    ? `${snap.history.length} samples this session view` : 'recording starts while the app runs';
}

function kv(label, value) {
  return `<div><span>${esc(label)}</span><b>${dash(value)}</b></div>`;
}
function renderBatteries() {
  const list = snap.batteries || [];
  $('#batteryCount').textContent = list.length ? `${list.length} found` : 'none found';
  if (!list.length) {
    $('#batteryList').innerHTML = '<p class="muted">No battery detected. This is expected on a desktop PC. ' +
      'On a laptop, see the Guide troubleshooting section.</p>';
    return;
  }
  $('#batteryList').innerHTML = list.map(b => `
    <article class="battery-card">
      <div class="panel-head"><h3>${esc(b.name)}${b.model ? ' · ' + esc(b.model) : ''}</h3>
        <span class="pill${b.percent !== null && b.percent <= settings.criticalThreshold && b.status === 'Discharging' ? ' red' : ''}">
          ${b.percent === null ? esc(b.status) : `${b.percent}% · ${esc(b.status)}`}</span></div>
      ${b.percent === null ? '' : `<div class="bar${b.percent <= settings.lowThreshold && b.status === 'Discharging' ? ' hot' : ''}"><i data-bar-pct="${Math.max(0, Math.min(100, b.percent))}"></i></div>`}
      <div class="kv">
        ${kv('Present', b.present ? 'Yes' : 'No')}
        ${kv('Capacity level', b.capacityLevel)}
        ${kv('Health', b.healthPercent === null ? (b.health || null) : `${b.healthPercent}%${b.health ? ' (' + b.health + ')' : ''}`)}
        ${kv('Cycle count', b.cycleCount)}
        ${kv('Voltage', b.voltageV === null ? null : `${b.voltageV} V`)}
        ${kv('Current', b.currentA === null ? null : `${b.currentA} A`)}
        ${kv('Power rate', b.powerW === null ? null : fmtW(b.powerW))}
        ${kv('Energy now', b.energyNowWh === null ? null : `${b.energyNowWh} Wh`)}
        ${kv('Energy full', b.energyFullWh === null ? null : `${b.energyFullWh} Wh`)}
        ${kv('Energy design', b.energyDesignWh === null ? null : `${b.energyDesignWh} Wh`)}
        ${kv('Charge full', b.chargeFullAh === null ? null : `${b.chargeFullAh} Ah`)}
        ${kv('Charge design', b.chargeDesignAh === null ? null : `${b.chargeDesignAh} Ah`)}
        ${kv('Time remaining', b.timeToEmptySec === null ? null : fmtDur(b.timeToEmptySec))}
        ${kv('Time until full', b.timeToFullSec === null ? null : fmtDur(b.timeToFullSec))}
        ${kv('Temperature', b.temperatureC === null ? null : `${b.temperatureC} °C`)}
        ${kv('Charge limit', b.chargeLimitEnd === null ? null : `${b.chargeLimitEnd}%`)}
        ${kv('Manufacturer', b.manufacturer)}
        ${kv('Technology', b.technology)}
        ${kv('Serial (local only)', b.serial)}
        ${kv('Source', b.source)}
      </div>
    </article>`).join('');
  applyBarWidths();
}

function drawChart(canvas, rows) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 600;
  const height = Number(canvas.getAttribute('height')) || 170;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = '#2c2c34'; ctx.fillStyle = '#b8ad97'; ctx.font = '12px system-ui';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = height - 18 - (pct / 100) * (height - 36);
    ctx.beginPath(); ctx.moveTo(38, y); ctx.lineTo(width - 8, y); ctx.stroke();
    ctx.fillText(`${pct}%`, 4, y + 4);
  }
  if (!rows || rows.length < 2) {
    ctx.fillStyle = '#b8ad97'; ctx.font = '14px system-ui';
    ctx.fillText('History is recording — the chart appears after a few samples.', 46, height / 2);
    return;
  }
  const t0 = rows[0].t; const t1 = rows[rows.length - 1].t || t0 + 1;
  const x = t => 38 + ((t - t0) / Math.max(1, t1 - t0)) * (width - 48);
  const yPct = p => height - 18 - (p / 100) * (height - 36);
  const maxW = Math.max(10, ...rows.map(r => Math.abs(r.powerW || 0)));
  const yW = w => height - 18 - ((w + maxW) / (2 * maxW)) * (height - 36);
  // Power first (red, behind), then percent (gold).
  ctx.strokeStyle = '#ff4d55'; ctx.lineWidth = 1.6; ctx.beginPath();
  let started = false;
  for (const r of rows) {
    if (r.powerW === null || r.powerW === undefined) { started = false; continue; }
    const px = x(r.t); const py = yW(r.powerW);
    if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.strokeStyle = '#e8b33c'; ctx.lineWidth = 2.4; ctx.beginPath();
  rows.forEach((r, i) => { const px = x(r.t); const py = yPct(r.percent); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
  ctx.stroke();
  const last = rows[rows.length - 1];
  ctx.fillStyle = '#f6d27a';
  ctx.beginPath(); ctx.arc(x(last.t), yPct(last.percent), 4, 0, Math.PI * 2); ctx.fill();
}
function drawCharts() {
  if (!snap) return;
  // Only the visible canvas: painting hidden charts wastes frame budget.
  if (currentView === 'overview') drawChart($('#chartOverview'), snap.history || []);
  else if (currentView === 'history') drawChart($('#chartHistory'), snap.history || []);
}

function renderHistory() {
  const stats = snap.historyStats || {};
  $('#historyCount').textContent = `${snap.historyCount} samples (max ${snap.historyMax})`;
  $('#historyStats').innerHTML = [
    card('Samples', String(stats.count ?? 0), 'bounded local history'),
    card('Charge range', stats.minPercent === null || stats.minPercent === undefined ? '—'
      : `${stats.minPercent}% – ${stats.maxPercent}%`, `average ${stats.avgPercent ?? '—'}%`),
    card('Avg discharge', stats.avgDischargeW === null || stats.avgDischargeW === undefined ? '—'
      : `${stats.avgDischargeW} W`, 'while discharging'),
    card('Charging samples', String(stats.chargeSamples ?? 0), `${stats.dischargeSamples ?? 0} discharging`),
  ].join('');
  const rows = (snap.history || []).slice(-30).reverse();
  $('#historyBody').innerHTML = rows.length ? rows.map(r => `<tr>
    <td>${esc(new Date(r.t).toLocaleString('en-US'))}</td><td>${esc(r.battery)}</td>
    <td>${r.percent}%</td><td>${esc(r.status)}</td><td>${esc(fmtW(r.powerW))}</td>
    <td>${r.voltageV === null ? '—' : esc(r.voltageV) + ' V'}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No samples yet. Keep BatteryForge running and history will appear here.</td></tr>';
}

function renderAlerts() {
  const list = snap.batteries || [];
  const withLimit = list.filter(b => b.chargeLimitFile);
  $('#chargeLimitBody').innerHTML = !list.length
    ? '<p class="muted">No battery on this system, so there is no charge limit to manage.</p>'
    : withLimit.length
      ? withLimit.map(b => `<p>${esc(b.name)} exposes <code>${esc(b.chargeLimitFile)}</code>; ` +
          `current limit <b>${b.chargeLimitEnd === null ? 'not reported' : b.chargeLimitEnd + '%'}</b>.</p>`).join('')
      : '<p class="muted">This hardware does not expose a charge-limit control in sysfs, ' +
        'so BatteryForge cannot change it. That is a firmware limit, not an app setting.</p>';
  const select = $('#limitBattery');
  const previous = select.value;
  select.innerHTML = list.length
    ? list.map(b => `<option value="${esc(b.name)}">${esc(b.name)}${b.chargeLimitFile ? '' : ' (no limit control)'}</option>`).join('')
    : '<option value="">No battery</option>';
  if (previous && list.some(b => b.name === previous)) select.value = previous;
  $('#limitPreview').disabled = !list.length;
  if (!list.length) $('#limitApply').disabled = true;

  const pp = snap.powerProfiles || { available: false, profiles: [] };
  $('#profileBody').innerHTML = pp.available
    ? `<p>Active profile: <span class="pill">${esc(pp.active || 'unknown')}</span></p>` +
      pp.profiles.map(p => `<div class="kv"><div><span>${esc(p.name)}</span><b>${esc(p.driver || 'driver not reported')}${p.degraded ? ' · degraded: ' + esc(p.degraded) : ''}</b></div></div>`).join('')
    : '<p class="muted">powerprofilesctl is not installed or did not answer, so power profiles ' +
      'cannot be shown or switched here. Battery monitoring is unaffected.</p>';
  $('#profileButtons').innerHTML = pp.available
    ? pp.profiles.map(p => `<button class="btn ${p.name === pp.active ? 'primary' : 'ghost'}"
        data-profile="${esc(p.name)}" ${p.name === pp.active ? 'disabled' : ''}>
        Switch to ${esc(p.name)}</button>`).join('')
    : '';
  $$('#profileButtons [data-profile]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const profile = btn.dataset.profile;
      const ok = await confirmModal('Switch power profile',
        `Switch the system power profile to "${profile}"? This runs powerprofilesctl set ${profile} and takes effect immediately.`,
        'Switch profile');
      if (!ok) { $('#profileMsg').textContent = 'Profile switch cancelled.'; return; }
      $('#profileMsg').textContent = 'Switching…';
      const res = await window.batteryForge.profileSet(profile);
      $('#profileMsg').textContent = res.ok ? `Active profile is now ${res.active}.` : (res.error || 'Switch failed.');
      refresh();
    });
  });
}

function renderBanner(events) {
  const banner = $('#alertBanner');
  if (events && events.length) {
    const ev = events[events.length - 1];
    banner.innerHTML = `<button class="btn ghost small" id="bannerClose">Dismiss</button>
      <b>${esc(ev.title)}:</b> ${esc(ev.body)}`;
    banner.hidden = false;
    $('#bannerClose').addEventListener('click', () => { banner.hidden = true; });
  }
}

function applySettingsToForms() {
  $('#interval').value = String(settings.refreshSec);
  $('#optRefresh').value = String(settings.refreshSec);
  $('#optRecord').checked = settings.recordHistory;
  $('#optAlerts').checked = settings.alertsEnabled;
  $('#optMotion').checked = settings.reducedMotion;
  $('#alertsEnabled').checked = settings.alertsEnabled;
  $('#lowThreshold').value = settings.lowThreshold;
  $('#criticalThreshold').value = settings.criticalThreshold;
  $('#cooldownMin').value = settings.cooldownMin;
  document.body.classList.toggle('reduced-motion', settings.reducedMotion);
}

let lastSnapSignature = '';
async function refresh() {
  try {
    snap = await window.batteryForge.snapshot();
    if (snap.settings) { settings = snap.settings; }
    // Focus preservation: signature-guard the rerender. An unchanged
    // snapshot (ignoring its timestamp) must not rebuild buttons/selects
    // under keyboard focus on every refresh tick; when data did change,
    // restore focus to the same control id after rendering.
    const { at, ...rest } = snap;
    const signature = currentView + '|' + JSON.stringify(rest);
    if (signature === lastSnapSignature) return;
    lastSnapSignature = signature;
    const ae = document.activeElement;
    const focusId = ae && ae !== document.body && ae.id ? ae.id : null;
    const focusValue = focusId && 'value' in ae ? ae.value : null;
    // Render only the visible view; hidden views render on navigation.
    renderView(currentView);
    renderBanner(snap.alertEvents);
    drawCharts();
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el && document.activeElement !== el) {
        if (focusValue !== null && 'value' in el && el.tagName === 'INPUT') el.value = focusValue;
        el.focus();
      }
    }
  } catch (err) {
    $('#sysLine').textContent = `Could not read battery data: ${err.message || err}`;
  }
}
function restartTimer() {
  if (timer) clearInterval(timer);
  timer = null;
  if (!paused) timer = setInterval(refresh, settings.refreshSec * 1000);
}
async function saveSettings(next, msgEl) {
  settings = await window.batteryForge.settingsSet(next);
  applySettingsToForms();
  restartTimer();
  if (msgEl) msgEl.textContent = 'Settings saved.';
  refresh();
}
async function doExport(kind, msgEl) {
  const res = await window.batteryForge.exportData(kind);
  if (msgEl) msgEl.textContent = res.ok ? `Exported to ${res.filePath}`
    : res.canceled ? 'Export cancelled.' : (res.error || 'Export failed.');
}

/* --- Wiring ------------------------------------------------------------ */
function init() {
  $('#tipsList').innerHTML = TIPS.map(([t, b]) =>
    `<article class="tip"><h3>${esc(t)}</h3><p>${esc(b)}</p></article>`).join('');
  $('#guideBody').innerHTML = (window.BATTERYFORGE_GUIDE || []).map(g =>
    `<div class="guide-item"><h3>${esc(g.title)}</h3><p>${esc(g.body)}</p></div>`).join('');

  $$('.nav-item').forEach(n => n.addEventListener('click', () => showView(n.dataset.view)));
  $$('[data-goto]').forEach(n => n.addEventListener('click', () => showView(n.dataset.goto)));
  $('#hamburger').addEventListener('click', openDrawer);
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#scrim').addEventListener('click', closeDrawer);
  $('#backBtn').addEventListener('click', () => {
    const prev = viewStack.pop();
    if (prev) showView(prev, false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeDrawer(); if (!$('#modalScrim').hidden) closeModal(false); }
  });
  $('#modalCancel').addEventListener('click', () => closeModal(false));
  $('#modalClose').addEventListener('click', () => closeModal(false));
  $('#modalConfirm').addEventListener('click', () => closeModal(true));

  $('#pauseBtn').addEventListener('click', () => {
    paused = !paused;
    $('#pauseBtn').textContent = paused ? 'Resume' : 'Pause';
    $('#pauseBtn').setAttribute('aria-pressed', String(paused));
    $('#liveDot').classList.toggle('paused', paused);
    restartTimer();
    if (!paused) refresh();
  });
  $('#interval').addEventListener('change', async e => {
    await saveSettings({ ...settings, refreshSec: Number(e.target.value) }, null);
  });

  $('#exportCsv').addEventListener('click', () => doExport('csv', $('#historyMsg')));
  $('#exportJson').addEventListener('click', () => doExport('json', $('#historyMsg')));
  $('#exportCsv2').addEventListener('click', () => doExport('csv', $('#historyMsg')));
  $('#exportJson2').addEventListener('click', () => doExport('json', $('#historyMsg')));
  $('#exportReport').addEventListener('click', () => doExport('report', $('#historyMsg')));
  $('#clearHistory').addEventListener('click', async () => {
    const ok = await confirmModal('Clear history',
      'Delete all recorded battery history on this computer? This cannot be undone.', 'Clear history');
    if (!ok) { $('#historyMsg').textContent = 'Clear cancelled.'; return; }
    const res = await window.batteryForge.historyClear();
    $('#historyMsg').textContent = res.ok ? 'History cleared.' : (res.error || 'Clear failed.');
    refresh();
  });

  $('#saveAlerts').addEventListener('click', () => saveSettings({
    ...settings,
    alertsEnabled: $('#alertsEnabled').checked,
    lowThreshold: Number($('#lowThreshold').value),
    criticalThreshold: Number($('#criticalThreshold').value),
    cooldownMin: Number($('#cooldownMin').value),
  }, $('#alertsMsg')));
  $('#saveSettings').addEventListener('click', () => saveSettings({
    ...settings,
    refreshSec: Number($('#optRefresh').value),
    recordHistory: $('#optRecord').checked,
    alertsEnabled: $('#optAlerts').checked,
    reducedMotion: $('#optMotion').checked,
  }, $('#settingsMsg')));

  $('#limitPreview').addEventListener('click', async () => {
    const battery = $('#limitBattery').value;
    const value = Number($('#limitValue').value);
    $('#limitMsg').textContent = 'Checking…';
    lastPlan = await window.batteryForge.chargePlan(battery, value);
    $('#limitPlan').textContent = lastPlan.preview || lastPlan.error || 'No preview available.';
    $('#limitApply').disabled = !(lastPlan.ok && lastPlan.canApply);
    $('#limitMsg').textContent = lastPlan.canApply
      ? 'Preview ready. Applying will ask for confirmation.'
      : 'This change cannot be applied safely on this system.';
  });
  $('#limitApply').addEventListener('click', async () => {
    if (!lastPlan || !lastPlan.canApply) return;
    const ok = await confirmModal('Apply charge limit',
      `${lastPlan.preview}\n\nApply this change now?`, 'Apply limit');
    if (!ok) { $('#limitMsg').textContent = 'Charge-limit change cancelled.'; return; }
    $('#limitMsg').textContent = 'Applying…';
    const res = await window.batteryForge.chargeApply(lastPlan.battery, lastPlan.value);
    $('#limitMsg').textContent = res.ok
      ? `Charge limit for ${res.battery} is now ${res.current}%.`
      : (res.error || 'Applying the charge limit failed.');
    $('#limitApply').disabled = true;
    refresh();
  });

  $('#githubBtn').addEventListener('click', () => window.batteryForge.openGithub());
  window.addEventListener('resize', drawCharts);

  showView('overview', false);
  window.batteryForge.settingsGet().then(s => {
    settings = s; applySettingsToForms(); restartTimer();
  }).catch(() => {});
  refresh().then(restartTimer);
}
document.addEventListener('DOMContentLoaded', init);

/* Back/close law (2026-12-17): report unsaved/running state to the
   main process, which asks Stay/Exit before the window closes. */
window.__arjCloseState = () => {
  const details = [];
  if ($('#alertsEnabled').checked !== !!settings.alertsEnabled ||
      Number($('#lowThreshold').value) !== Number(settings.lowThreshold) ||
      Number($('#criticalThreshold').value) !== Number(settings.criticalThreshold) ||
      Number($('#cooldownMin').value) !== Number(settings.cooldownMin))
    details.push('Low-battery alert settings have not been saved.');
  if (Number($('#optRefresh').value) !== Number(settings.refreshSec) ||
      $('#optRecord').checked !== !!settings.recordHistory ||
      $('#optAlerts').checked !== !!settings.alertsEnabled ||
      $('#optMotion').checked !== !!settings.reducedMotion)
    details.push('Settings changes have not been saved.');
  if (lastPlan && lastPlan.canApply && !$('#limitApply').disabled)
    details.push('A previewed charge-limit change has not been applied; exiting discards that preview.');
  else if (Number($('#limitValue').value) !== 80)
    details.push('The charge-limit form has an unapplied value that will be lost.');
  if (!$('#modalScrim').hidden)
    details.push('A confirmation is open; exiting cancels it and changes nothing.');
  return { dirty: details.length > 0, running: false, detail: details.join(' ') };
};
