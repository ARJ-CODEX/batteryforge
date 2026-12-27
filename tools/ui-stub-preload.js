'use strict';
/* BatteryForge UI smoke stub. Seeds a hostile-named battery,
   history, profiles, and a no-battery mode toggled by the smoke script. */
const { contextBridge } = require('electron');

const LONG = 'X'.repeat(90); // overflow-audit hostile unbroken token
let settings = { refreshSec: 5, lowThreshold: 20, criticalThreshold: 10,
  cooldownMin: 30, alertsEnabled: true, fullAlertEnabled: false, fullThreshold: 90,
  tempAlertEnabled: true, tempThresholdC: 50, recordHistory: true, reducedMotion: false };
let noBattery = false;
let activeProfile = 'balanced';
let limit = 80;
let history = [];
const now = Date.now();
for (let i = 0; i < 60; i++) {
  history.push({ t: now - (60 - i) * 60000, battery: 'BAT0',
    percent: 90 - i, status: 'Discharging', powerW: -14.2, voltageV: 11.6, healthPercent: 85.7 });
}
const battery = {
  name: 'BAT0', type: 'Battery', present: true, status: 'Discharging', percent: 31,
  capacityLevel: 'Normal', health: 'Good', healthPercent: 85.7, cycleCount: 214,
  voltageV: 123.456, voltageMinDesignV: 10.8, currentA: 123.456, powerW: -1234.5,
  energyNowWh: 12345.67, energyFullWh: 48, energyDesignWh: 34567.89,
  chargeNowAh: null, chargeFullAh: null, chargeDesignAh: null,
  timeToEmptySec: 3780, timeToFullSec: null, temperatureC: 31.2,
  manufacturer: 'A.R.J Cells ' + LONG, model: '<script>alert(1)</script> ' + LONG,
  technology: 'Li-ion-' + LONG, serial: 'STUB-SERIAL-' + LONG,
  chargeLimitStart: 75, chargeLimitEnd: 80,
  chargeLimitFile: 'charge_control_end_threshold', source: 'sysfs + upower',
};
function snapshot() {
  return {
    at: Date.now(),
    batteries: noBattery ? [] : [{ ...battery, chargeLimitEnd: limit }],
    adapters: [{ name: 'AC-' + LONG, type: 'Mains', online: false, manufacturer: LONG, model: LONG }],
    noBattery, rootAvailable: true, upowerAvailable: true,
    powerProfiles: { available: true, active: activeProfile, profiles: [
      { name: 'performance', driver: 'platform-profile-' + LONG, degraded: LONG },
      { name: 'balanced', driver: 'platform-profile', degraded: null },
      { name: 'power-saver', driver: 'platform-profile', degraded: null },
    ] },
    chargeLimitSupported: !noBattery,
    alertEvents: [], settings, history,
    insights: noBattery ? {} : { BAT0: { battery: 'BAT0', wearPercent: 14.3,
      healthGrade: 'Good', dischargeRatePctPerHour: 59, chargeRatePctPerHour: null,
      projectedPercentIn1h: 0, runtimeEstimateSec: 3780,
      equivalentCyclesRecorded: 0.59, deepestPercentRecorded: 31,
      dischargeSessionsRecorded: 1, timeBelowLowSecApprox: 0,
      healthDeltaPoints: null, samplesUsed: history.length } },
    historyStats: { count: history.length, minPercent: 31, maxPercent: 90,
      avgPercent: 60.5, avgDischargeW: 14.2, firstAt: history[0]?.t || null,
      lastAt: history[history.length - 1]?.t || null, chargeSamples: 0,
      dischargeSamples: history.length },
    historyCount: history.length, historyMax: 1234567,
  };
}
contextBridge.exposeInMainWorld('batteryForge', {
  snapshot: async () => snapshot(),
  settingsGet: async () => settings,
  settingsSet: async s => { settings = { ...settings, ...s }; return settings; },
  chargePlan: async (batteryName, value) => ({
    ok: true, canApply: true, battery: batteryName, value, current: limit,
    method: 'direct',
    preview: `Write ${value} to /sys/class/power_supply/${batteryName}/charge_control_end_threshold (currently ${limit}).`,
  }),
  chargeApply: async (batteryName, value) => { limit = value;
    return { ok: true, battery: batteryName, value, current: value, method: 'direct' }; },
  profileSet: async profile => { activeProfile = profile;
    return { ok: true, profile, active: profile }; },
  historyClear: async () => { history = []; return { ok: true }; },
  exportData: async kind => ({ ok: true, filePath: `/tmp/batteryforge-stub.${kind}` }),
  openGithub: async () => {},
  openLink: async () => ({ ok: true }),
  __setNoBattery: async v => { noBattery = !!v; },
});
