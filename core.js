'use strict';
/* BatteryForge core logic by A.R.J. Pure functions: sysfs/upower parsing,
   health and time estimates, alert evaluation, bounded history, exports,
   and input validation. No I/O, no shell, no network. */

const HISTORY_MAX = 5000;
const PROFILES = ['performance', 'balanced', 'power-saver'];

function numOrNull(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}
function intOrNull(v) { const n = numOrNull(v); return n === null ? null : Math.trunc(n); }
function strOrNull(v, max = 128) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().slice(0, max);
  return s ? s : null;
}
function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
function round(n, places = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

const STATUSES = ['Charging', 'Discharging', 'Full', 'Not charging', 'Unknown'];
function normalizeStatus(v) {
  const s = strOrNull(v, 32);
  if (!s) return 'Unknown';
  const hit = STATUSES.find(x => x.toLowerCase() === s.toLowerCase());
  if (hit) return hit;
  if (/pending-charge/i.test(s)) return 'Not charging';
  if (/pending-discharge/i.test(s)) return 'Discharging';
  if (/empty/i.test(s)) return 'Discharging';
  if (/fully/i.test(s)) return 'Full';
  return 'Unknown';
}

/* Parse one /sys/class/power_supply/<name> directory, given as a map of
   file name to file content. All sysfs units are micro-units. */
function parseSysfsBattery(name, files) {
  const f = files || {};
  const get = k => (Object.prototype.hasOwnProperty.call(f, k) ? f[k] : null);
  const micro = k => { const n = numOrNull(get(k)); return n === null ? null : n / 1e6; };

  const energyNowWh = micro('energy_now');
  const energyFullWh = micro('energy_full');
  const energyDesignWh = micro('energy_full_design');
  const chargeNowAh = micro('charge_now');
  const chargeFullAh = micro('charge_full');
  const chargeDesignAh = micro('charge_full_design');
  const voltageV = micro('voltage_now');
  const currentA = micro('current_now');

  let percent = intOrNull(get('capacity'));
  if (percent === null && energyNowWh !== null && energyFullWh > 0) {
    percent = Math.round((energyNowWh / energyFullWh) * 100);
  }
  if (percent === null && chargeNowAh !== null && chargeFullAh > 0) {
    percent = Math.round((chargeNowAh / chargeFullAh) * 100);
  }
  if (percent !== null) percent = clamp(percent, 0, 100);

  let healthPercent = null;
  if (energyFullWh !== null && energyDesignWh > 0) {
    healthPercent = round((energyFullWh / energyDesignWh) * 100, 1);
  } else if (chargeFullAh !== null && chargeDesignAh > 0) {
    healthPercent = round((chargeFullAh / chargeDesignAh) * 100, 1);
  }
  if (healthPercent !== null) healthPercent = clamp(healthPercent, 0, 150);

  const status = normalizeStatus(get('status'));
  let powerW = micro('power_now');
  if (powerW === null && voltageV !== null && currentA !== null) {
    powerW = voltageV * currentA;
  }
  if (powerW !== null) {
    powerW = Math.abs(powerW);
    if (status === 'Discharging') powerW = -powerW;
    else if (status !== 'Charging') powerW = status === 'Full' ? 0 : powerW;
    powerW = round(powerW, 2);
  }

  // Time estimate: prefer kernel-provided seconds, else energy / power.
  let timeToEmptySec = intOrNull(get('time_to_empty_now')) ?? intOrNull(get('time_to_empty_avg'));
  let timeToFullSec = intOrNull(get('time_to_full_now')) ?? intOrNull(get('time_to_full_avg'));
  const rate = powerW === null ? null : Math.abs(powerW);
  if (timeToEmptySec === null && status === 'Discharging' && rate > 0.05 && energyNowWh !== null) {
    timeToEmptySec = Math.round((energyNowWh / rate) * 3600);
  }
  if (timeToFullSec === null && status === 'Charging' && rate > 0.05 &&
      energyNowWh !== null && energyFullWh !== null && energyFullWh > energyNowWh) {
    timeToFullSec = Math.round(((energyFullWh - energyNowWh) / rate) * 3600);
  }
  if (timeToEmptySec !== null && (timeToEmptySec < 0 || timeToEmptySec > 7 * 24 * 3600)) timeToEmptySec = null;
  if (timeToFullSec !== null && (timeToFullSec < 0 || timeToFullSec > 7 * 24 * 3600)) timeToFullSec = null;

  const tempRaw = numOrNull(get('temp'));
  const chargeLimitEnd = intOrNull(get('charge_control_end_threshold')) ??
    intOrNull(get('charge_stop_threshold'));
  const chargeLimitStart = intOrNull(get('charge_control_start_threshold')) ??
    intOrNull(get('charge_start_threshold'));

  return {
    name: strOrNull(name, 64) || 'BAT',
    type: strOrNull(get('type'), 32) || 'Battery',
    present: get('present') === null ? true : String(get('present')).trim() !== '0',
    status,
    percent,
    capacityLevel: strOrNull(get('capacity_level'), 32),
    health: strOrNull(get('health'), 32),
    healthPercent,
    cycleCount: intOrNull(get('cycle_count')),
    voltageV: round(voltageV, 3),
    voltageMinDesignV: round(micro('voltage_min_design'), 3),
    currentA: round(currentA, 3),
    powerW,
    energyNowWh: round(energyNowWh, 2),
    energyFullWh: round(energyFullWh, 2),
    energyDesignWh: round(energyDesignWh, 2),
    chargeNowAh: round(chargeNowAh, 3),
    chargeFullAh: round(chargeFullAh, 3),
    chargeDesignAh: round(chargeDesignAh, 3),
    timeToEmptySec,
    timeToFullSec,
    temperatureC: tempRaw === null ? null : round(tempRaw / 10, 1),
    manufacturer: strOrNull(get('manufacturer')),
    model: strOrNull(get('model_name')),
    technology: strOrNull(get('technology'), 32),
    // Serial stays local: shown in the app, excluded from every export.
    serial: strOrNull(get('serial_number'), 64),
    chargeLimitStart: chargeLimitStart === null ? null : clamp(chargeLimitStart, 0, 100),
    chargeLimitEnd: chargeLimitEnd === null ? null : clamp(chargeLimitEnd, 0, 100),
    chargeLimitFile: get('charge_control_end_threshold') !== null
      ? 'charge_control_end_threshold'
      : (get('charge_stop_threshold') !== null ? 'charge_stop_threshold' : null),
    source: 'sysfs',
  };
}

function parseSysfsAdapter(name, files) {
  const f = files || {};
  const get = k => (Object.prototype.hasOwnProperty.call(f, k) ? f[k] : null);
  const onlineRaw = get('online');
  return {
    name: strOrNull(name, 64) || 'AC',
    type: strOrNull(get('type'), 32) || 'Mains',
    online: onlineRaw === null ? null : String(onlineRaw).trim() === '1',
    manufacturer: strOrNull(get('manufacturer')),
    model: strOrNull(get('model_name')),
  };
}

/* Parse `upower -i <path>` output (key: value lines). */
function parseUpower(text) {
  const out = {};
  for (const line of String(text || '').split('\n').slice(0, 200)) {
    const m = line.match(/^\s*([a-z][a-z0-9 -]*?)\s*:\s*(.+?)\s*$/i);
    if (m) out[m[1].toLowerCase()] = m[2].slice(0, 160);
  }
  const pct = out.percentage ? numOrNull(out.percentage.replace('%', '')) : null;
  const cap = out.capacity ? numOrNull(out.capacity.replace('%', '')) : null;
  const energyRate = out['energy-rate'] ? numOrNull(out['energy-rate'].replace(/[^0-9.+-]/g, '')) : null;
  const voltage = out.voltage ? numOrNull(out.voltage.replace(/[^0-9.+-]/g, '')) : null;
  const parseDuration = s => {
    if (!s) return null;
    const m = s.match(/([0-9.]+)\s*(hours?|minutes?|seconds?|days?)/i);
    if (!m) return null;
    const v = Number(m[1]);
    const unit = m[2].toLowerCase();
    const mult = unit.startsWith('day') ? 86400 : unit.startsWith('hour') ? 3600
      : unit.startsWith('minute') ? 60 : 1;
    return Math.round(v * mult);
  };
  return {
    nativePath: strOrNull(out['native-path'], 64),
    vendor: strOrNull(out.vendor),
    model: strOrNull(out.model),
    state: out.state ? normalizeStatus(out.state) : null,
    percent: pct === null ? null : clamp(Math.round(pct), 0, 100),
    healthPercent: cap === null ? null : clamp(round(cap, 1), 0, 150),
    energyRateW: energyRate === null ? null : round(Math.abs(energyRate), 2),
    voltageV: voltage === null ? null : round(voltage, 3),
    timeToEmptySec: parseDuration(out['time to empty']),
    timeToFullSec: parseDuration(out['time to full']),
    present: out.present === undefined ? null : /^yes$/i.test(out.present),
    rechargeable: out.rechargeable === undefined ? null : /^yes$/i.test(out.rechargeable),
  };
}

/* Fill gaps in a sysfs battery from upower data; sysfs wins where present. */
function mergeUpower(battery, up) {
  if (!battery || !up) return battery;
  const b = { ...battery, source: 'sysfs + upower' };
  if (b.percent === null) b.percent = up.percent;
  if (b.healthPercent === null) b.healthPercent = up.healthPercent;
  if (b.voltageV === null) b.voltageV = up.voltageV;
  if (b.manufacturer === null) b.manufacturer = up.vendor;
  if (b.model === null) b.model = up.model;
  if (b.timeToEmptySec === null) b.timeToEmptySec = up.timeToEmptySec;
  if (b.timeToFullSec === null) b.timeToFullSec = up.timeToFullSec;
  if (b.powerW === null && up.energyRateW !== null) {
    b.powerW = b.status === 'Discharging' ? -up.energyRateW : up.energyRateW;
  }
  return b;
}

/* Parse `powerprofilesctl list` output. */
function parsePowerProfiles(text) {
  const profiles = [];
  let active = null;
  let current = null;
  for (const line of String(text || '').split('\n').slice(0, 120)) {
    const head = line.match(/^(\*?)\s*([a-z][a-z0-9-]*):\s*$/i);
    if (head && PROFILES.includes(head[2].toLowerCase())) {
      current = { name: head[2].toLowerCase(), driver: null, degraded: null };
      profiles.push(current);
      if (head[1] === '*') active = current.name;
      continue;
    }
    if (current) {
      const d = line.match(/^\s*Driver:\s*(.+?)\s*$/i);
      if (d) current.driver = d[1].slice(0, 80);
      const g = line.match(/^\s*Degraded:\s*(.+?)\s*$/i);
      if (g) current.degraded = g[1].slice(0, 80);
    }
  }
  return { active, profiles };
}

function validateSettings(input) {
  const s = (input && typeof input === 'object') ? input : {};
  let low = clamp(intOrNull(s.lowThreshold) ?? 20, 5, 60);
  let critical = clamp(intOrNull(s.criticalThreshold) ?? 10, 3, 59);
  if (critical >= low) critical = Math.max(3, low - 1);
  return {
    refreshSec: [2, 5, 10, 30].includes(intOrNull(s.refreshSec)) ? intOrNull(s.refreshSec) : 5,
    lowThreshold: low,
    criticalThreshold: critical,
    cooldownMin: clamp(intOrNull(s.cooldownMin) ?? 30, 1, 240),
    alertsEnabled: s.alertsEnabled !== false,
    recordHistory: s.recordHistory !== false,
    reducedMotion: s.reducedMotion === true,
  };
}

/* Alert evaluation with hysteresis re-arm and a notification cooldown.
   state: { [batteryName]: { level, lastNotifiedAt } } — treated immutably. */
function evaluateAlerts(state, batteries, settings, nowMs) {
  const prev = (state && typeof state === 'object') ? state : {};
  const next = {};
  const events = [];
  const cfg = validateSettings(settings);
  for (const b of batteries || []) {
    const name = b.name;
    const before = prev[name] || { level: 'ok', lastNotifiedAt: null };
    let level = 'ok';
    if (b.present && b.percent !== null && b.status === 'Discharging') {
      if (b.percent <= cfg.criticalThreshold) level = 'critical';
      else if (b.percent <= cfg.lowThreshold) level = 'low';
    }
    // Hysteresis: once alerted, stay in that level until charge recovers
    // past low + 2 or charging starts, so a flickering percent cannot spam.
    if (level === 'ok' && before.level !== 'ok' && b.status === 'Discharging' &&
        b.percent !== null && b.percent <= cfg.lowThreshold + 2) {
      level = before.level === 'critical' && b.percent > cfg.criticalThreshold + 2
        ? 'low' : before.level;
    }
    // null (not 0) marks "never notified": 0 is a valid timestamp.
    let lastNotifiedAt = before.lastNotifiedAt ?? null;
    const rank = { ok: 0, low: 1, critical: 2 };
    if (cfg.alertsEnabled && level !== 'ok') {
      const worsened = rank[level] > rank[before.level || 'ok'];
      const cooldownDone = lastNotifiedAt !== null &&
        nowMs - lastNotifiedAt >= cfg.cooldownMin * 60000;
      if (worsened || cooldownDone || lastNotifiedAt === null) {
        events.push({
          battery: name, level, percent: b.percent,
          title: level === 'critical' ? 'Battery critical' : 'Battery low',
          body: `${name} is at ${b.percent}% and discharging.`,
          at: nowMs,
        });
        lastNotifiedAt = nowMs;
      }
    }
    if (level === 'ok') lastNotifiedAt = null;
    next[name] = { level, lastNotifiedAt };
  }
  return { events, state: next };
}

function validateSample(s) {
  if (!s || typeof s !== 'object') return null;
  const t = numOrNull(s.t);
  const percent = numOrNull(s.percent);
  if (t === null || percent === null || t <= 0) return null;
  return {
    t: Math.trunc(t),
    battery: strOrNull(s.battery, 64) || 'BAT',
    percent: clamp(Math.round(percent), 0, 100),
    status: normalizeStatus(s.status),
    powerW: s.powerW === null || s.powerW === undefined ? null : round(numOrNull(s.powerW), 2),
    voltageV: s.voltageV === null || s.voltageV === undefined ? null : round(numOrNull(s.voltageV), 3),
    healthPercent: s.healthPercent === null || s.healthPercent === undefined
      ? null : round(numOrNull(s.healthPercent), 1),
  };
}

const validatedHistories = new WeakSet();
function appendHistory(list, sample, max = HISTORY_MAX) {
  // Lists returned by appendHistory are already validated and sorted;
  // revalidating 5,000 samples on every append would be wasted work.
  const alreadyClean = Array.isArray(list) && validatedHistories.has(list);
  const clean = alreadyClean ? [...list]
    : (Array.isArray(list) ? list : []).map(validateSample).filter(Boolean);
  const s = validateSample(sample);
  if (s) clean.push(s);
  if (!alreadyClean || (s && clean.length > 1 && clean[clean.length - 2].t > s.t)) {
    clean.sort((a, b) => a.t - b.t);
  }
  const bounded = clean.length > max ? clean.slice(clean.length - max) : clean;
  validatedHistories.add(bounded);
  return bounded;
}

function historyStats(list) {
  // Single pass, no intermediate arrays: this runs on every refresh over
  // up to HISTORY_MAX samples. Validation semantics match validateSample.
  let count = 0;
  let minPercent = null;
  let maxPercent = null;
  let sumPercent = 0;
  let dischargeSum = 0;
  let dischargeCount = 0;
  let firstAt = null;
  let lastAt = null;
  let chargeSamples = 0;
  let dischargeSamples = 0;
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || typeof s !== 'object') continue;
    const t = numOrNull(s.t);
    const rawPercent = numOrNull(s.percent);
    if (t === null || rawPercent === null || t <= 0) continue;
    const percent = clamp(Math.round(rawPercent), 0, 100);
    count++;
    if (minPercent === null || percent < minPercent) minPercent = percent;
    if (maxPercent === null || percent > maxPercent) maxPercent = percent;
    sumPercent += percent;
    const powerW = s.powerW === null || s.powerW === undefined
      ? null : round(numOrNull(s.powerW), 2);
    if (powerW !== null && powerW < 0) { dischargeSum += Math.abs(powerW); dischargeCount++; }
    if (firstAt === null) firstAt = Math.trunc(t);
    lastAt = Math.trunc(t);
    const status = normalizeStatus(s.status);
    if (status === 'Charging') chargeSamples++;
    else if (status === 'Discharging') dischargeSamples++;
  }
  if (!count) return { count: 0, minPercent: null, maxPercent: null, avgPercent: null,
    avgDischargeW: null, firstAt: null, lastAt: null, chargeSamples: 0, dischargeSamples: 0 };
  return {
    count, minPercent, maxPercent,
    avgPercent: round(sumPercent / count, 1),
    avgDischargeW: dischargeCount ? round(dischargeSum / dischargeCount, 2) : null,
    firstAt, lastAt, chargeSamples, dischargeSamples,
  };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function historyToCsv(list) {
  const rows = (Array.isArray(list) ? list : []).map(validateSample).filter(Boolean);
  const head = 'timestamp_iso,battery,percent,status,power_w,voltage_v,health_percent';
  const lines = rows.map(r => [
    new Date(r.t).toISOString(), r.battery, r.percent, r.status,
    r.powerW, r.voltageV, r.healthPercent,
  ].map(csvCell).join(','));
  return [head, ...lines].join('\n') + '\n';
}
function historyToJson(list, exportedAt = Date.now()) {
  const rows = (Array.isArray(list) ? list : []).map(validateSample).filter(Boolean);
  return {
    app: 'BatteryForge', version: '1.0.0', owner: 'A.R.J',
    exportedAt: new Date(exportedAt).toISOString(),
    stats: historyStats(rows), samples: rows,
  };
}

const BATTERY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
function validateChargeLimit(input) {
  const s = (input && typeof input === 'object') ? input : {};
  const battery = typeof s.battery === 'string' ? s.battery.trim() : '';
  if (!BATTERY_NAME_RE.test(battery) || battery.includes('..')) {
    return { ok: false, error: 'Invalid battery name.' };
  }
  const value = intOrNull(s.value);
  if (value === null || value < 50 || value > 100) {
    return { ok: false, error: 'Charge limit must be a whole number from 50 to 100.' };
  }
  return { ok: true, battery, value, confirmed: s.confirmed === true };
}
function validateProfile(input) {
  const s = (input && typeof input === 'object') ? input : {};
  const profile = typeof s.profile === 'string' ? s.profile.trim().toLowerCase() : '';
  if (!PROFILES.includes(profile)) return { ok: false, error: 'Unknown power profile.' };
  return { ok: true, profile, confirmed: s.confirmed === true };
}

function formatDuration(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

function sanitizeBatteryForExport(b) {
  const { serial, ...rest } = b || {};
  return rest;
}
function buildReport(snapshot, history) {
  return {
    app: 'BatteryForge', version: '1.0.0', owner: 'A.R.J',
    generatedAt: new Date(snapshot && snapshot.at ? snapshot.at : Date.now()).toISOString(),
    batteries: ((snapshot && snapshot.batteries) || []).map(sanitizeBatteryForExport),
    adapters: (snapshot && snapshot.adapters) || [],
    powerProfiles: (snapshot && snapshot.powerProfiles) || null,
    historyStats: historyStats(history || []),
    note: 'Generated locally by BatteryForge. Serial numbers are never exported.',
  };
}

const TIPS = [
  { title: 'Heat is the main enemy',
    body: 'Lithium-ion batteries age faster when hot. Keep vents clear, avoid charging under blankets or in direct sun, and pause heavy work if the base feels hot.' },
  { title: 'Partial charge is fine',
    body: 'Modern lithium-ion cells do not need full discharge cycles. Short top-ups do not harm them; deep discharge to 0% adds wear, so plug in before the battery is empty when you can.' },
  { title: 'Charge limits help desk use',
    body: 'If the laptop mostly stays plugged in, a charge limit around 80% (where the hardware exposes one) reduces time spent at maximum voltage, which slows calendar aging.' },
  { title: 'Health below 80% is noticeable',
    body: 'Health here is full-charge capacity divided by design capacity. Below roughly 80%, runtime loss becomes obvious and replacement is worth considering.' },
  { title: 'Power profile trades speed for time',
    body: 'Power Saver caps performance to extend runtime; Performance does the opposite. Balanced is the right default for most work.' },
  { title: 'Storage charge',
    body: 'For storage of weeks or more, leave the battery near 40–60% in a cool place rather than full or empty.' },
  { title: 'Watch the discharge rate',
    body: 'A sudden jump in watts while idle usually means a background task. Check the History view trend before blaming the battery.' },
  { title: 'Cycle count context',
    body: 'One cycle is a full 100% of discharge in total, not one plug-in. Many laptop batteries are rated for several hundred cycles before health drops near 80%.' },
];

module.exports = {
  HISTORY_MAX, PROFILES, TIPS,
  numOrNull, intOrNull, strOrNull, clamp, round, normalizeStatus,
  parseSysfsBattery, parseSysfsAdapter, parseUpower, mergeUpower,
  parsePowerProfiles, validateSettings, evaluateAlerts,
  validateSample, appendHistory, historyStats, historyToCsv, historyToJson,
  validateChargeLimit, validateProfile, formatDuration,
  sanitizeBatteryForExport, buildReport, BATTERY_NAME_RE,
};
