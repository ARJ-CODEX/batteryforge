'use strict';
/* BatteryForge core logic. Pure functions: sysfs/upower parsing,
   health and time estimates, alert evaluation, bounded history, exports,
   and input validation. No I/O, no shell, no network. */

const VERSION = '1.0.4';
const HISTORY_MAX = 5000;
const PROFILES = ['performance', 'balanced', 'power-saver'];

function numOrNull(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const t = v.trim();
  // Empty sysfs attributes are "not reported", never 0: Number('') === 0
  // would turn a missing capacity into a false 0% critical battery.
  // Hex/binary/scientific coercions ('0x10' -> 16) are likewise rejected;
  // sysfs and upower report plain decimal.
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
/* Strict whole numbers for settings/charge-limit input: 80.9 and '0x50'
   must not silently become 80. */
function strictIntOrNull(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : null;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  return null;
}
function intOrNull(v) { const n = numOrNull(v); return n === null ? null : Math.trunc(n); }
function strOrNull(v, max = 128) {
  if (v === null || v === undefined) return null;
  // Cap by code point: a UTF-16 slice can leave a lone surrogate.
  const s = [...String(v).trim()].slice(0, max).join('');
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

  // Plausible-range guards: garbage firmware values (negative energy,
  // -12 V, 2500 C) are "not reported", never displayed as fact.
  const ranged = (v, lo, hi) => (v === null || v < lo || v > hi ? null : v);
  const energyNowWh = ranged(micro('energy_now'), 0, 10000);
  const energyFullWh = ranged(micro('energy_full'), 0, 10000);
  const energyDesignWh = ranged(micro('energy_full_design'), 0, 10000);
  const chargeNowAh = ranged(micro('charge_now'), 0, 1000);
  const chargeFullAh = ranged(micro('charge_full'), 0, 1000);
  const chargeDesignAh = ranged(micro('charge_full_design'), 0, 1000);
  const voltageV = ranged(micro('voltage_now'), 0.01, 100);
  const currentA = ranged(micro('current_now'), -100, 100);

  let percent = intOrNull(get('capacity'));
  // Out-of-range capacity (-5, 250) is garbage firmware data: clamping it
  // would invent a fake 0% critical or fake 100% full battery.
  if (percent !== null && (percent < 0 || percent > 100)) percent = null;
  if (percent === null && energyNowWh !== null && energyFullWh > 0) {
    percent = Math.round((energyNowWh / energyFullWh) * 100);
  }
  if (percent === null && chargeNowAh !== null && chargeFullAh > 0) {
    percent = Math.round((chargeNowAh / chargeFullAh) * 100);
  }
  if (percent !== null) percent = clamp(percent, 0, 100);

  let healthPercent = null;
  // A full capacity of exactly 0 is firmware "not reported", not a dead
  // battery at 0% health; >150% is garbage, not a clamped fact.
  if (energyFullWh > 0 && energyDesignWh > 0) {
    healthPercent = round((energyFullWh / energyDesignWh) * 100, 1);
  } else if (chargeFullAh > 0 && chargeDesignAh > 0) {
    healthPercent = round((chargeFullAh / chargeDesignAh) * 100, 1);
  }
  if (healthPercent !== null && healthPercent > 150) healthPercent = null;

  const status = normalizeStatus(get('status'));
  let powerW = micro('power_now');
  if (powerW === null && voltageV !== null && currentA !== null) {
    powerW = voltageV * currentA;
  }
  if (powerW !== null && Math.abs(powerW) > 1000) powerW = null;
  if (powerW !== null) {
    powerW = Math.abs(powerW);
    // Sign is only known while charging/discharging. A positive rate in
    // Unknown/Not-charging state must not be labelled "charging".
    if (status === 'Discharging') powerW = -powerW;
    else if (status === 'Full') powerW = 0;
    else if (status !== 'Charging') powerW = null;
    if (powerW !== null) powerW = round(powerW, 2);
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
  // Kernel 0 means "unknown", not "empty/full right now".
  if (timeToEmptySec !== null && (timeToEmptySec <= 0 || timeToEmptySec > 7 * 24 * 3600)) timeToEmptySec = null;
  if (timeToFullSec !== null && (timeToFullSec <= 0 || timeToFullSec > 7 * 24 * 3600)) timeToFullSec = null;
  // A kernel estimate for the opposite direction is stale: a Full battery
  // must not show "1 h remaining", a charging one no time-to-empty.
  if (status !== 'Discharging') timeToEmptySec = null;
  if (status !== 'Charging') timeToFullSec = null;

  const tempRaw = numOrNull(get('temp'));
  const temperatureC = tempRaw === null ? null : round(tempRaw / 10, 1);
  const limitOrNull = v => (v === null || v < 0 || v > 100 ? null : v);
  const chargeLimitEnd = limitOrNull(intOrNull(get('charge_control_end_threshold')) ??
    intOrNull(get('charge_stop_threshold')));
  const chargeLimitStart = limitOrNull(intOrNull(get('charge_control_start_threshold')) ??
    intOrNull(get('charge_start_threshold')));
  const cycleRaw = intOrNull(get('cycle_count'));

  return {
    name: strOrNull(name, 64) || 'BAT',
    type: strOrNull(get('type'), 32) || 'Battery',
    // sysfs present is 0/1. Missing/garbage is unknown (null), never a
    // fabricated present or absent; only an explicit 0 means absent.
    present: String(get('present')).trim() === '1' ? true
      : String(get('present')).trim() === '0' ? false : null,
    status,
    percent,
    capacityLevel: strOrNull(get('capacity_level'), 32),
    health: strOrNull(get('health'), 32),
    healthPercent,
    cycleCount: cycleRaw === null || cycleRaw < 0 || cycleRaw > 100000 ? null : cycleRaw,
    voltageV: round(voltageV, 3),
    voltageMinDesignV: round(ranged(micro('voltage_min_design'), 0.01, 100), 3),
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
    temperatureC: temperatureC === null || temperatureC < -50 || temperatureC > 150 ? null : temperatureC,
    manufacturer: strOrNull(get('manufacturer')),
    model: strOrNull(get('model_name')),
    technology: strOrNull(get('technology'), 32),
    // Serial stays local: shown in the app, excluded from every export.
    serial: strOrNull(get('serial_number'), 64),
    chargeLimitStart,
    chargeLimitEnd,
    // An empty/garbage threshold file is not a usable control.
    chargeLimitFile: intOrNull(get('charge_control_end_threshold')) !== null
      ? 'charge_control_end_threshold'
      : (intOrNull(get('charge_stop_threshold')) !== null ? 'charge_stop_threshold' : null),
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
    online: String(onlineRaw).trim() === '1' ? true
      : String(onlineRaw).trim() === '0' ? false : null,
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
  const pctRaw = out.percentage ? numOrNull(out.percentage.replace('%', '')) : null;
  const pct = pctRaw === null || pctRaw < 0 || pctRaw > 100 ? null : pctRaw;
  const cap = out.capacity ? numOrNull(out.capacity.replace('%', '')) : null;
  // First whitespace token only, strictly parsed: stripping punctuation
  // turned a comma-decimal '1,5 W' into a false 15 W.
  const firstNum = v => (v ? numOrNull(v.trim().split(/\s+/)[0]) : null);
  const energyRate = firstNum(out['energy-rate']);
  const voltage = firstNum(out.voltage);
  const parseDuration = s => {
    if (!s) return null;
    const m = s.match(/([0-9.]+)\s*(hours?|minutes?|seconds?|days?)/i);
    if (!m) return null;
    const v = Number(m[1]);
    const unit = m[2].toLowerCase();
    const mult = unit.startsWith('day') ? 86400 : unit.startsWith('hour') ? 3600
      : unit.startsWith('minute') ? 60 : 1;
    const sec = Math.round(v * mult);
    return sec > 0 && sec <= 7 * 24 * 3600 ? sec : null;
  };
  const native = strOrNull(out['native-path'], 64);
  return {
    // A native-path is a battery name, never a path: '../../etc' from a
    // hostile/broken upower must not become a displayed/exported name.
    nativePath: native && BATTERY_NAME_RE.test(native) && !native.includes('..') ? native : null,
    vendor: strOrNull(out.vendor),
    model: strOrNull(out.model),
    state: out.state ? normalizeStatus(out.state) : null,
    percent: pct === null ? null : clamp(Math.round(pct), 0, 100),
    healthPercent: cap === null || cap <= 0 || cap > 150 ? null : round(cap, 1),
    energyRateW: energyRate === null || Math.abs(energyRate) > 1000 ? null : round(Math.abs(energyRate), 2),
    voltageV: voltage === null || voltage <= 0 || voltage > 100 ? null : round(voltage, 3),
    timeToEmptySec: parseDuration(out['time to empty']),
    timeToFullSec: parseDuration(out['time to full']),
    present: out.present === undefined ? null
      : /^yes$/i.test(out.present) ? true : /^no$/i.test(out.present) ? false : null,
    rechargeable: out.rechargeable === undefined ? null
      : /^yes$/i.test(out.rechargeable) ? true : /^no$/i.test(out.rechargeable) ? false : null,
  };
}

/* Fill gaps in a sysfs battery from upower data; sysfs wins where present. */
function mergeUpower(battery, up) {
  if (!battery || !up) return battery;
  const b = { ...battery, source: 'sysfs + upower' };
  if (b.status === 'Unknown' && up.state) b.status = up.state;
  // Unknown sysfs presence is filled by upower; an upower "present: no"
  // battery must never be shown/alerted as present.
  if ((b.present === null || b.present === undefined) && up.present !== null &&
      up.present !== undefined) b.present = up.present;
  if (b.percent === null) b.percent = up.percent;
  if (b.healthPercent === null) b.healthPercent = up.healthPercent;
  if (b.voltageV === null) b.voltageV = up.voltageV;
  if (b.manufacturer === null) b.manufacturer = up.vendor;
  if (b.model === null) b.model = up.model;
  if (b.timeToEmptySec === null && b.status === 'Discharging') b.timeToEmptySec = up.timeToEmptySec;
  if (b.timeToFullSec === null && b.status === 'Charging') b.timeToFullSec = up.timeToFullSec;
  if (b.powerW === null && up.energyRateW !== null) {
    if (b.status === 'Discharging') b.powerW = -up.energyRateW;
    else if (b.status === 'Charging') b.powerW = up.energyRateW;
    else if (b.status === 'Full') b.powerW = 0;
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
      const name = head[2].toLowerCase();
      // First block per profile wins; duplicates must not duplicate UI
      // buttons or let a later '*' steal the active marker.
      if (profiles.some(p => p.name === name)) { current = null; continue; }
      current = { name, driver: null, degraded: null };
      profiles.push(current);
      if (head[1] === '*' && !active) active = current.name;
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
  let low = clamp(strictIntOrNull(s.lowThreshold) ?? 20, 5, 60);
  let critical = clamp(strictIntOrNull(s.criticalThreshold) ?? 10, 3, 59);
  if (critical >= low) critical = Math.max(3, low - 1);
  return {
    refreshSec: [2, 5, 10, 30].includes(strictIntOrNull(s.refreshSec)) ? strictIntOrNull(s.refreshSec) : 5,
    lowThreshold: low,
    criticalThreshold: critical,
    cooldownMin: clamp(strictIntOrNull(s.cooldownMin) ?? 30, 1, 240),
    alertsEnabled: s.alertsEnabled !== false,
    fullAlertEnabled: s.fullAlertEnabled === true,
    fullThreshold: clamp(strictIntOrNull(s.fullThreshold) ?? 90, 50, 100),
    tempAlertEnabled: s.tempAlertEnabled !== false,
    tempThresholdC: clamp(strictIntOrNull(s.tempThresholdC) ?? 50, 35, 70),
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
  const seenNames = new Set();
  for (const b of Array.isArray(batteries) ? batteries : []) {
    if (!b || typeof b !== 'object' || seenNames.has(b.name)) continue;
    seenNames.add(b.name);
    const name = b.name;
    const before = prev[name] || { level: 'ok', lastNotifiedAt: null };
    let level = 'ok';
    if (b.present !== false && b.percent !== null && b.status === 'Discharging') {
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
    // Full-charge and temperature alerts, each with its own hysteresis
    // re-arm and cooldown so they dedupe independently of low alerts.
    const kindState = (key, active, makeEvent) => {
      const beforeKind = (before[key] && typeof before[key] === 'object')
        ? before[key] : { active: false, lastNotifiedAt: null };
      let last = beforeKind.lastNotifiedAt ?? null;
      if (cfg.alertsEnabled && active) {
        const entered = !beforeKind.active;
        const cooled = last !== null && nowMs - last >= cfg.cooldownMin * 60000;
        if (entered || cooled || last === null) {
          events.push(makeEvent());
          last = nowMs;
        }
      }
      if (!active) last = null;
      return { active, lastNotifiedAt: last };
    };
    const fullActive = cfg.fullAlertEnabled && b.present !== false && b.percent !== null &&
      (b.status === 'Charging' || b.status === 'Full' ||
        ((before.full && before.full.active) && b.status !== 'Discharging' &&
          b.percent >= cfg.fullThreshold - 2)) &&
      b.percent >= (before.full && before.full.active
        ? cfg.fullThreshold - 2 : cfg.fullThreshold);
    const full = kindState('full', !!fullActive, () => ({
      battery: name, level: 'full', percent: b.percent,
      title: 'Battery charged',
      body: `${name} has reached ${b.percent}% (your ${cfg.fullThreshold}% reminder). You can unplug it.`,
      at: nowMs,
    }));
    const tempC = (typeof b.temperatureC === 'number' && Number.isFinite(b.temperatureC))
      ? b.temperatureC : null;
    const tempActive = cfg.tempAlertEnabled && b.present !== false && tempC !== null &&
      tempC >= (before.temp && before.temp.active
        ? cfg.tempThresholdC - 3 : cfg.tempThresholdC);
    const temp = kindState('temp', !!tempActive, () => ({
      battery: name, level: 'temperature', percent: b.percent,
      title: 'Battery temperature high',
      body: `${name} is at ${tempC} °C (your ${cfg.tempThresholdC} °C limit). Check airflow and pause heavy work.`,
      at: nowMs,
    }));
    next[name] = { level, lastNotifiedAt, full, temp };
  }
  return { events, state: next };
}

function validateSample(s) {
  if (!s || typeof s !== 'object') return null;
  const t = numOrNull(s.t);
  const percent = numOrNull(s.percent);
  // Bounded timestamps: a crafted history file with t=1e20 made
  // Date#toISOString throw and broke every export; a far-future sample
  // would poison range filters and charts, so allow only 1 day of skew.
  // Out-of-range percent is rejected, not clamped into a fake 0%/100%.
  if (t === null || percent === null || t <= 0 ||
      t > Math.min(4102444800000, Date.now() + 86400000) ||
      percent < 0 || percent > 100) return null;
  const capped = (v, lo, hi, places) => {
    const n = v === null || v === undefined ? null : numOrNull(v);
    return n === null || n < lo || n > hi ? null : round(n, places);
  };
  return {
    t: Math.trunc(t),
    battery: strOrNull(s.battery, 64) || 'BAT',
    percent: Math.round(percent),
    status: normalizeStatus(s.status),
    powerW: capped(s.powerW, -1000, 1000, 2),
    voltageV: capped(s.voltageV, 0, 100, 3),
    healthPercent: capped(s.healthPercent, 0, 150, 1),
  };
}

const validatedHistories = new WeakSet();
function appendHistory(list, sample, max = HISTORY_MAX) {
  // A NaN/non-positive cap must never silently unbound the history.
  if (!Number.isFinite(max) || max < 1) max = HISTORY_MAX;
  max = Math.trunc(max);
  // Lists returned by appendHistory are already validated and sorted;
  // revalidating 5,000 samples on every append would be wasted work.
  const alreadyClean = Array.isArray(list) && validatedHistories.has(list);
  const rawList = Array.isArray(list) ? list : [];
  // Bound validation work on a crafted over-limit history file; samples
  // are appended chronologically, so the newest tail is what survives.
  const clean = alreadyClean ? [...list]
    : (rawList.length > 50000 ? rawList.slice(-50000) : rawList)
        .map(validateSample).filter(Boolean);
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
    if (t === null || rawPercent === null || t <= 0 ||
        t > Math.min(4102444800000, Date.now() + 86400000) ||
        rawPercent < 0 || rawPercent > 100) continue;
    const percent = Math.round(rawPercent);
    count++;
    if (minPercent === null || percent < minPercent) minPercent = percent;
    if (maxPercent === null || percent > maxPercent) maxPercent = percent;
    sumPercent += percent;
    const rawPower = s.powerW === null || s.powerW === undefined
      ? null : numOrNull(s.powerW);
    // Same plausibility cap as validateSample: crafted -1e9 W must not
    // poison the average discharge rate.
    const powerW = rawPower === null || rawPower < -1000 || rawPower > 1000
      ? null : round(rawPower, 2);
    if (powerW !== null && powerW < 0) { dischargeSum += Math.abs(powerW); dischargeCount++; }
    const tt = Math.trunc(t);
    if (firstAt === null || tt < firstAt) firstAt = tt;
    if (lastAt === null || tt > lastAt) lastAt = tt;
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
  let s = String(v);
  // Spreadsheet formula injection: a crafted battery name like
  // '=2+5+cmd|...' in a history file must stay inert text in Excel.
  // Numeric cells (e.g. negative watts) are not strings and stay numeric.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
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
function safeIso(ms) {
  const n = numOrNull(ms);
  const d = new Date(n === null ? Date.now() : n);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
function historyToJson(list, exportedAt = Date.now()) {
  const rows = (Array.isArray(list) ? list : []).map(validateSample).filter(Boolean);
  // JSON exports include the insights summary, as the guide states:
  // one entry per recorded battery, derived only from recorded samples
  // (latest recorded health/status/percent; fields history does not
  // record, like energy remaining, stay null instead of guessed).
  const names = [...new Set(rows.map(r => r.battery))];
  const insights = names.map(name => {
    const mine = rows.filter(r => r.battery === name)
      .sort((x, y) => x.t - y.t);
    const latest = mine[mine.length - 1] || {};
    const latestHealth = [...mine].reverse()
      .find(r => r.healthPercent !== null);
    return batteryInsights({
      name, percent: latest.percent, status: latest.status,
      healthPercent: latestHealth ? latestHealth.healthPercent : null,
    }, rows);
  });
  return {
    app: 'BatteryForge', version: VERSION, owner: 'A.R.J',
    exportedAt: safeIso(exportedAt),
    stats: historyStats(rows), insights, samples: rows,
  };
}

const BATTERY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
function validateChargeLimit(input) {
  const s = (input && typeof input === 'object') ? input : {};
  const battery = typeof s.battery === 'string' ? s.battery.trim() : '';
  if (!BATTERY_NAME_RE.test(battery) || battery.includes('..')) {
    return { ok: false, error: 'Invalid battery name.' };
  }
  const value = strictIntOrNull(s.value);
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
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '—';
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
    app: 'BatteryForge', version: VERSION, owner: 'A.R.J',
    generatedAt: safeIso(snapshot && snapshot.at ? snapshot.at : Date.now()),
    batteries: ((snapshot && snapshot.batteries) || []).map(sanitizeBatteryForExport),
    insights: ((snapshot && snapshot.batteries) || []).map(b =>
      batteryInsights(b, history || [])),
    adapters: (snapshot && snapshot.adapters) || [],
    powerProfiles: (snapshot && snapshot.powerProfiles) || null,
    historyStats: historyStats(history || []),
    note: 'Generated locally by BatteryForge. Serial numbers are never exported.',
  };
}


/* Free insights derived only from reported values and recorded history.
   Every field is null when the underlying data was not reported or the
   recorded span is too short: an estimate is never invented. Rates use
   whole-segment totals (percent points over hours) and require at least
   10 minutes and 2 points of movement, so 1% quantization cannot fake a
   precise-looking rate. Gaps over 6 h are not treated as continuous use. */
function batteryInsights(battery, history, settings) {
  const cfg = validateSettings(settings);
  const b = battery || {};
  const health = (typeof b.healthPercent === 'number' && Number.isFinite(b.healthPercent))
    ? b.healthPercent : null;
  const rows = (Array.isArray(history) ? history : [])
    .map(validateSample).filter(Boolean)
    .filter(r => !b.name || r.battery === b.name)
    .sort((x, y) => x.t - y.t);
  let dropPoints = 0, dropSec = 0, risePoints = 0, riseSec = 0;
  let belowLowSec = 0, sessions = 0, deepest = null;
  let healthFirst = null, healthLast = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (deepest === null || r.percent < deepest) deepest = r.percent;
    if (r.status === 'Discharging' &&
        (i === 0 || rows[i - 1].status !== 'Discharging')) sessions++;
    if (r.healthPercent !== null) {
      if (!healthFirst) healthFirst = r;
      healthLast = r;
    }
    if (i === 0) continue;
    const prev = rows[i - 1];
    const dt = (r.t - prev.t) / 1000;
    if (dt < 30 || dt > 6 * 3600) continue;
    // A >20-point jump in one segment is a discontinuity (battery swap,
    // gauge recalibration), not a rate: excluding it keeps a single jump
    // from faking an 80%/h discharge rate or 0.8 recorded cycles.
    if (prev.status === 'Discharging' && r.status === 'Discharging') {
      const d = prev.percent - r.percent;
      if (d >= 0 && d <= 20) { dropPoints += d; dropSec += dt; }
      if (prev.percent <= cfg.lowThreshold) belowLowSec += Math.min(dt, 600);
    }
    if (prev.status === 'Charging' && r.status === 'Charging') {
      const d = r.percent - prev.percent;
      if (d >= 0 && d <= 20) { risePoints += d; riseSec += dt; }
    }
  }
  const rate = (points, sec) => (sec >= 600 && points >= 2
    ? round(points / (sec / 3600), 1) : null);
  const dischargeRate = rate(dropPoints, dropSec);
  const chargeRate = rate(risePoints, riseSec);
  const stats = historyStats(rows);
  const percent = (typeof b.percent === 'number' && Number.isFinite(b.percent))
    ? b.percent : null;
  let runtimeSec = null;
  if (b.status === 'Discharging') {
    if (typeof b.energyNowWh === 'number' && b.energyNowWh > 0 &&
        stats.avgDischargeW > 0) {
      runtimeSec = Math.round((b.energyNowWh / stats.avgDischargeW) * 3600);
    } else if (typeof b.timeToEmptySec === 'number') runtimeSec = b.timeToEmptySec;
    // A near-zero recorded average must not project a 500-hour runtime.
    if (runtimeSec !== null && (runtimeSec <= 0 || runtimeSec > 7 * 24 * 3600)) runtimeSec = null;
  }
  return {
    battery: b.name || null,
    wearPercent: health === null ? null : round(Math.max(0, 100 - health), 1),
    healthGrade: health === null ? null
      : health >= 90 ? 'Excellent' : health >= 80 ? 'Good'
      : health >= 70 ? 'Fair' : 'Poor',
    dischargeRatePctPerHour: dischargeRate,
    chargeRatePctPerHour: chargeRate,
    projectedPercentIn1h: (percent !== null && dischargeRate !== null &&
      b.status === 'Discharging')
      ? clamp(Math.round(percent - dischargeRate), 0, 100) : null,
    runtimeEstimateSec: runtimeSec,
    equivalentCyclesRecorded: dropSec > 0 ? round(dropPoints / 100, 2) : null,
    deepestPercentRecorded: deepest,
    dischargeSessionsRecorded: rows.length ? sessions : null,
    timeBelowLowSecApprox: rows.length ? Math.round(belowLowSec) : null,
    healthDeltaPoints: (healthFirst && healthLast && healthLast !== healthFirst &&
      healthLast.t - healthFirst.t >= 3600000)
      ? round(healthLast.healthPercent - healthFirst.healthPercent, 1) : null,
    samplesUsed: rows.length,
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
  VERSION, HISTORY_MAX, PROFILES, TIPS,
  numOrNull, intOrNull, strictIntOrNull, strOrNull, clamp, round, normalizeStatus,
  parseSysfsBattery, parseSysfsAdapter, parseUpower, mergeUpower,
  parsePowerProfiles, validateSettings, evaluateAlerts,
  validateSample, appendHistory, historyStats, historyToCsv, historyToJson,
  validateChargeLimit, validateProfile, formatDuration,
  sanitizeBatteryForExport, buildReport, batteryInsights, BATTERY_NAME_RE,
};
