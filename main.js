'use strict';
/* BatteryForge main process by A.R.J. Least-privilege IPC, no shell,
   sandboxed renderer, tracked child processes killed on quit, bounded
   local history, desktop notifications for low-battery alerts. */
const { app, BrowserWindow, ipcMain, shell, dialog, Notification } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const core = require('./core');
const engine = require('./engine');

let win = null;
let settings = core.validateSettings(null);
let history = [];
let alertState = {};
let lastSampleAt = 0;
let historySaveTimer = null;

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function historyPath() { return path.join(app.getPath('userData'), 'history.json'); }

async function loadJson(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}
async function saveJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, file);
}
async function loadSettings() {
  settings = core.validateSettings(await loadJson(settingsPath()));
  return settings;
}
async function saveSettings(next) {
  settings = core.validateSettings(next);
  await saveJsonAtomic(settingsPath(), settings);
  return settings;
}
async function loadHistory() {
  const raw = await loadJson(historyPath());
  history = core.appendHistory(Array.isArray(raw) ? raw : [], null);
  return history;
}
function scheduleHistorySave() {
  if (historySaveTimer) return;
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null;
    saveJsonAtomic(historyPath(), history).catch(() => {});
  }, 1500);
  if (historySaveTimer.unref) historySaveTimer.unref();
}

function recordAndAlert(snap) {
  const now = snap.at;
  if (settings.recordHistory && snap.batteries.length && now - lastSampleAt >= 5000) {
    let added = false;
    for (const b of snap.batteries) {
      if (b.present && b.percent !== null) {
        history = core.appendHistory(history, {
          t: now, battery: b.name, percent: b.percent, status: b.status,
          powerW: b.powerW, voltageV: b.voltageV, healthPercent: b.healthPercent,
        });
        added = true;
      }
    }
    if (added) { lastSampleAt = now; scheduleHistorySave(); }
  }
  const { events, state } = core.evaluateAlerts(alertState, snap.batteries, settings, now);
  alertState = state;
  for (const ev of events) {
    if (Notification.isSupported()) {
      try {
        new Notification({
          title: `BatteryForge: ${ev.title}`,
          body: ev.body,
          icon: path.join(__dirname, 'icon-192.png'),
          urgency: ev.level === 'critical' ? 'critical' : 'normal',
        }).show();
      } catch { /* notification daemon unavailable; in-app banner still shows */ }
    }
  }
  return events;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1220, height: 860, minWidth: 380, minHeight: 560,
    backgroundColor: '#0a0a0c', title: 'BatteryForge',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { win = null; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    await loadSettings();
    await loadHistory();
    ipcMain.handle('bf:snapshot', async () => {
      const snap = await engine.snapshot();
      const alertEvents = recordAndAlert(snap);
      return { ...snap, alertEvents, settings,
        history: history.slice(-1000), historyStats: core.historyStats(history),
        historyCount: history.length, historyMax: core.HISTORY_MAX };
    });
    ipcMain.handle('bf:settings-get', () => settings);
    ipcMain.handle('bf:settings-set', (_e, input) => saveSettings(input));
    ipcMain.handle('bf:charge-plan', (_e, input) => engine.chargeLimitPlan(input));
    ipcMain.handle('bf:charge-apply', (_e, input) => engine.applyChargeLimit(input));
    ipcMain.handle('bf:profile-set', (_e, input) => engine.setPowerProfile(input));
    ipcMain.handle('bf:history-clear', async (_e, input) => {
      if (!input || input.confirmed !== true) return { ok: false, error: 'Confirmation is required.' };
      history = [];
      lastSampleAt = 0;
      await saveJsonAtomic(historyPath(), history);
      return { ok: true };
    });
    ipcMain.handle('bf:export', async (_e, input) => {
      const kind = input && input.kind;
      if (!['csv', 'json', 'report'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      // Exports are generated in the main process from local data,
      // never from renderer-supplied content. Serials are excluded.
      const names = { csv: 'batteryforge-history.csv', json: 'batteryforge-history.json',
        report: 'batteryforge-report.json' };
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Export BatteryForge data',
        defaultPath: names[kind],
        filters: [{ name: kind === 'csv' ? 'CSV' : 'JSON',
          extensions: [kind === 'csv' ? 'csv' : 'json'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      let body;
      if (kind === 'csv') body = core.historyToCsv(history);
      else if (kind === 'json') body = JSON.stringify(core.historyToJson(history), null, 2) + '\n';
      else body = JSON.stringify(core.buildReport(await engine.snapshot(), history), null, 2) + '\n';
      await fsp.writeFile(filePath, body, 'utf8');
      return { ok: true, filePath };
    });
    ipcMain.handle('bf:open-github', () => shell.openExternal('https://github.com/ARJ-CODEX'));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('before-quit', () => {
  engine.killAllChildren();
  if (historySaveTimer) { clearTimeout(historySaveTimer); historySaveTimer = null; }
});
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
