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
  // Unique tmp name opened with 'wx': a pre-planted symlink at a fixed
  // .tmp path must never redirect this write outside the target file.
  const tmp = file + '.tmp-' + process.pid + '-' +
    Math.random().toString(36).slice(2);
  try {
    await fsp.writeFile(tmp, JSON.stringify(value, null, 2),
      { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, file);
  } catch (e) {
    try { await fsp.unlink(tmp); } catch { /* never created */ }
    throw e;
  }
}
/* Synchronous flush for before-quit: a deferred history save must not be
   silently dropped just because quit bypassed the close guard. */
function saveJsonAtomicSync(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' +
    Math.random().toString(36).slice(2);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2),
      { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* never created */ }
    throw e;
  }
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
  // Never unref'd: a pending save is real work, and the close/quit paths
  // below flush it explicitly instead of dropping it silently.
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null;
    saveJsonAtomic(historyPath(), history).catch(() => {});
  }, 1500);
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


/* ---------- Back/close law (2026-12-17) ----------
   Closing the window from the root screen always asks Stay/Exit first
   (Stay is the default). Unsaved data or a running operation gets
   stronger wording naming exactly what would be lost or stopped.
   Cleanup (child processes, timers, auto-revert/restore) runs only
   after Exit is confirmed, so a confirmed exit leaves no zombie or
   orphaned processes behind. Internal navigation stays immediate
   unless unsaved data or a running operation is involved. */
let arjAllowClose = false;
let arjClosePromptOpen = false;
const arjMainCloseState = () => engine.activeChildren() > 0
    ? { running: true, detail: 'A battery or power-profile command is still running and will be stopped.' } : null;
const arjCleanupBeforeExit = async () => {
    engine.killAllChildren();
    if (historySaveTimer) { clearTimeout(historySaveTimer); historySaveTimer = null; }
    try { await saveJsonAtomic(historyPath(), history); } catch {}
  };
async function arjRendererCloseState(target) {
  try {
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return null;
    return await Promise.race([
      target.webContents.executeJavaScript(
        'window.__arjCloseState ? window.__arjCloseState() : null'),
      new Promise(resolve => setTimeout(() => resolve(null), 1500)),
    ]);
  } catch { return null; }
}
function installCloseGuard(target) {
  target.on('close', event => {
    if (arjAllowClose) return;
    event.preventDefault();
    if (arjClosePromptOpen) return;
    arjClosePromptOpen = true;
    void (async () => {
      try {
        const states = [await arjRendererCloseState(target)];
        try { states.push(arjMainCloseState ? arjMainCloseState() : null); } catch {}
        const details = [];
        let dirty = false;
        let running = false;
        for (const state of states) {
          if (!state || typeof state !== 'object') continue;
          if (state.dirty) dirty = true;
          if (state.running) running = true;
          if (typeof state.detail === 'string' && state.detail.trim() &&
              !details.includes(state.detail.trim())) details.push(state.detail.trim());
        }
        const atRisk = dirty || running || details.length > 0;
        const { response } = await dialog.showMessageBox(target, {
          type: atRisk ? 'warning' : 'question',
          title: 'Exit BatteryForge?',
          message: atRisk
            ? 'Exit BatteryForge and discard or stop what is in progress?'
            : 'Exit BatteryForge?',
          detail: details.length ? details.join('\n\n')
            : 'Choose Stay to keep using BatteryForge, or Exit to close it.',
          buttons: ['Stay', 'Exit'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response !== 1) return;
        try { await arjCleanupBeforeExit(); } catch {}
        arjAllowClose = true;
        if (!target.isDestroyed()) target.close();
      } finally {
        arjClosePromptOpen = false;
      }
    })();
  });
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
  installCloseGuard(win);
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
  if (historySaveTimer) {
    clearTimeout(historySaveTimer); historySaveTimer = null;
    try { saveJsonAtomicSync(historyPath(), history); } catch { /* best effort */ }
  }
});
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
