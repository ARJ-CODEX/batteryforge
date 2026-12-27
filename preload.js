'use strict';
/* BatteryForge preload. Narrow, explicit bridge only. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('batteryForge', {
  snapshot: () => ipcRenderer.invoke('bf:snapshot'),
  settingsGet: () => ipcRenderer.invoke('bf:settings-get'),
  settingsSet: s => ipcRenderer.invoke('bf:settings-set', s),
  chargePlan: (battery, value) => ipcRenderer.invoke('bf:charge-plan', { battery, value }),
  chargeApply: (battery, value) => ipcRenderer.invoke('bf:charge-apply', { battery, value, confirmed: true }),
  profileSet: profile => ipcRenderer.invoke('bf:profile-set', { profile, confirmed: true }),
  historyClear: () => ipcRenderer.invoke('bf:history-clear', { confirmed: true }),
  exportData: kind => ipcRenderer.invoke('bf:export', { kind }),
  openGithub: () => ipcRenderer.invoke('bf:open-github'),
  openLink: key => ipcRenderer.invoke('bf:open-link', { key }),
});
