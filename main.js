'use strict';
/* BatteryForge main process. Least-privilege IPC, no shell,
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
let historyDirty = false;
let historySaveChain = Promise.resolve();
let settingsSaveChain = Promise.resolve();

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function historyPath() { return path.join(app.getPath('userData'), 'history.json'); }

/* Bounded load with corrupt-file preservation: an over-limit or
   unparseable settings/history file is renamed aside (never silently
   overwritten by the next save, destroying recoverable data) and the
   app starts from defaults. */
async function loadJson(file, maxBytes, shapeOk) {
  let raw;
  try {
    const st = await fsp.stat(file);
    // A FIFO/device/directory at the data path must not hang startup
    // (opening a FIFO blocks); it is preserved aside like corrupt data.
    if (!st.isFile() || st.size > maxBytes) throw new Error('over-limit');
    raw = await fsp.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (shapeOk && !shapeOk(parsed)) throw new Error('wrong-shape');
    return parsed;
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    try {
      await fsp.rename(file, file + '.corrupt-' + Date.now());
    } catch { /* preservation is best effort; defaults still apply */ }
    return null;
  }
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
  settings = core.validateSettings(await loadJson(settingsPath(), 64 * 1024,
    v => v !== null && typeof v === 'object' && !Array.isArray(v)));
  return settings;
}
function saveSettings(next) {
  // Serialize saves: overlapping writes must not rename out of order
  // and silently revert the newer settings.
  const run = settingsSaveChain.then(() => saveSettingsInner(next));
  settingsSaveChain = run.catch(() => {});
  return run;
}
async function saveSettingsInner(next) {
  const validated = core.validateSettings(next);
  const body = JSON.stringify(validated, null, 2);
  await saveJsonAtomic(settingsPath(), validated);
  // Read-back verification, and only then commit in memory: a failed
  // write must not leave main/renderer believing settings were saved.
  const readBack = await fsp.readFile(settingsPath(), 'utf8');
  if (readBack !== body) throw new Error('Settings read-back did not match.');
  settings = validated;
  return settings;
}
async function loadHistory() {
  const raw = await loadJson(historyPath(), 8 * 1024 * 1024, Array.isArray);
  history = core.appendHistory(Array.isArray(raw) ? raw : [], null);
  historyDirty = false;
  return history;
}
/* Serialized history writes: a clear and a scheduled save must never
   rename out of order and resurrect cleared history on disk. */
function saveHistoryNow() {
  const snapshot = history;
  const run = historySaveChain.then(async () => {
    const body = JSON.stringify(snapshot, null, 2);
    await saveJsonAtomic(historyPath(), snapshot);
    // Read-back verification like settings/export: a save that did not
    // land must stay dirty and retry, never report success.
    if (await fsp.readFile(historyPath(), 'utf8') !== body) {
      throw new Error('History read-back did not match.');
    }
    if (history === snapshot) historyDirty = false;
  });
  historySaveChain = run.catch(() => {});
  return run;
}
function scheduleHistorySave() {
  historyDirty = true;
  if (historySaveTimer) return;
  // Never unref'd: a pending save is real work, and the close/quit paths
  // below flush it explicitly instead of dropping it silently. A failed
  // save (disk full) retries instead of vanishing: historyDirty stays
  // set, so quit/close flush it too.
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null;
    saveHistoryNow().catch(() => {
      if (historyDirty && !historySaveTimer) {
        historySaveTimer = setTimeout(() => {
          historySaveTimer = null;
          if (historyDirty) scheduleHistorySave();
        }, 15000);
      }
    });
  }, 1500);
}

function recordAndAlert(snap) {
  const now = snap.at;
  if (settings.recordHistory && snap.batteries.length && now - lastSampleAt >= 5000) {
    let added = false;
    for (const b of snap.batteries) {
      if (b.present !== false && b.percent !== null) {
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
const arjMainCloseState = () => {
    if (engine.isMutating()) return { running: true,
      detail: 'A charge-limit or power-profile change is still running and will be stopped.' };
    if (engine.activeChildren() > 0) return { running: true,
      detail: 'A battery or power-profile command is still running and will be stopped.' };
    return null;
  };
const arjCleanupBeforeExit = async () => {
    engine.killAllChildren();
    if (historySaveTimer) { clearTimeout(historySaveTimer); historySaveTimer = null; }
    // Bounded: a hung disk save must not trap the confirmed Exit forever;
    // before-quit still flushes dirty history synchronously.
    const bounded = p => Promise.race([p.catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 3000))]);
    await bounded(settingsSaveChain);
    await bounded(saveHistoryNow());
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
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  // No web permission is ever needed; deny by default.
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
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
    // IPC sender guard: only this app's own window on its own file page
    // may invoke handlers (defence in depth behind the sandbox).
    const guard = fn => (event, input) => {
      const frame = event && event.senderFrame;
      if (!win || event.sender !== win.webContents || !frame ||
          !String(frame.url || '').startsWith('file://') ||
          !String(frame.url).endsWith('/index.html')) {
        throw new Error('Refused IPC from an unexpected sender.');
      }
      return fn(input);
    };
    ipcMain.handle('bf:snapshot', guard(async () => {
      const snap = await engine.snapshot();
      const alertEvents = recordAndAlert(snap);
      return { ...snap, alertEvents, settings,
        insights: Object.fromEntries(snap.batteries.map(b =>
          [b.name, core.batteryInsights(b, history, settings)])),
        history: history.slice(-core.HISTORY_MAX), historyStats: core.historyStats(history),
        historyCount: history.length, historyMax: core.HISTORY_MAX };
    }));
    ipcMain.handle('bf:settings-get', guard(() => settings));
    ipcMain.handle('bf:settings-set', guard(input => saveSettings(input)));
    ipcMain.handle('bf:charge-plan', guard(input => engine.chargeLimitPlan(input)));
    ipcMain.handle('bf:charge-apply', guard(input => engine.applyChargeLimit(input)));
    ipcMain.handle('bf:profile-set', guard(input => engine.setPowerProfile(input)));
    ipcMain.handle('bf:history-clear', guard(async input => {
      if (!input || input.confirmed !== true) return { ok: false, error: 'Confirmation is required.' };
      const previous = history;
      history = [];
      lastSampleAt = 0;
      historyDirty = true;
      try {
        await saveHistoryNow();
      } catch (e) {
        // Roll back: a failed clear must not diverge memory from disk
        // (cleared history resurrecting on next launch) or claim success.
        history = previous;
        historyDirty = true;
        scheduleHistorySave();
        return { ok: false, error: 'Clearing history failed: ' +
          String((e && e.message) || e).slice(0, 200) };
      }
      return { ok: true };
    }));
    let exportInFlight = false;
    ipcMain.handle('bf:export', guard(async input => {
      // One export at a time: overlapping save dialogs could rename over
      // each other and report success for the other export's content.
      if (exportInFlight) return { ok: false, error: 'An export is already in progress. Finish it first.' };
      exportInFlight = true;
      try { return await exportInner(input); }
      finally { exportInFlight = false; }
    }));
    async function exportInner(input) {
      const kind = input && input.kind;
      if (!['csv', 'json', 'report'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      // Exports are generated in the main process from local data,
      // never from renderer-supplied content. Serials are excluded.
      const names = { csv: 'batteryforge-history.csv', json: 'batteryforge-history.json',
        report: 'batteryforge-report.json' };
      if (!win || win.isDestroyed()) return { ok: false, error: 'Window is not available.' };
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
      // Atomic export with read-back: a partial/interrupted write must
      // never replace a good file or be reported as success.
      const tmp = filePath + '.tmp-' + process.pid + '-' +
        Math.random().toString(36).slice(2);
      try {
        await fsp.writeFile(tmp, body, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        await fsp.rename(tmp, filePath);
        const readBack = await fsp.readFile(filePath, 'utf8');
        if (readBack !== body) throw new Error('Export read-back did not match.');
      } catch (e) {
        try { await fsp.unlink(tmp); } catch { /* never created */ }
        return { ok: false, error: 'Export failed: ' +
          String((e && e.message) || e).slice(0, 200) };
      }
      return { ok: true, filePath };
    }
    ipcMain.handle('bf:open-github', guard(() => shell.openExternal('https://github.com/ARJ-CODEX')));
    // A.R.J link icons: fixed allowlist only, never a renderer-supplied URL.
    const ARJ_LINKS = { github: 'https://github.com/ARJ-CODEX',
      apps: 'https://arj-apps.pages.dev', donate: 'https://arj-donate.pages.dev' };
    ipcMain.handle('bf:open-link', guard(input => {
      const url = input && ARJ_LINKS[input.key];
      if (!url) return { ok: false, error: 'Unknown link.' };
      return shell.openExternal(url).then(() => ({ ok: true }));
    }));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('before-quit', () => {
  engine.killAllChildren();
  if (historySaveTimer) { clearTimeout(historySaveTimer); historySaveTimer = null; }
  // Flush whenever history is dirty, not only while a timer is pending:
  // a previously failed save must not be dropped at quit.
  if (historyDirty) {
    try { saveJsonAtomicSync(historyPath(), history); historyDirty = false; }
    catch { /* best effort */ }
  }
});
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
