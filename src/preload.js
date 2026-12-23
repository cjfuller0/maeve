// The renderer's only door to the main process.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, ...args) => cb(...args));

contextBridge.exposeInMainWorld("maeve", {
  env: () => ipcRenderer.invoke("env"),
  loadSession: () => ipcRenderer.invoke("session:load"),
  saveSession: (data) => ipcRenderer.send("session:save", data),
  finalSession: (data) => ipcRenderer.send("session:final", data),
  spawn: (opts) => ipcRenderer.send("pty:spawn", opts),
  write: (id, data) => ipcRenderer.send("pty:write", id, data),
  resize: (id, cols, rows) => ipcRenderer.send("pty:resize", id, cols, rows),
  hangup: (id) => ipcRenderer.send("pty:hangup", id),
  popupMenu: (items) => ipcRenderer.invoke("menu:popup", items),
  notify: (n) => ipcRenderer.send("notify", n),
  badge: (count) => ipcRenderer.send("badge", count),
  openExternal: (url) => ipcRenderer.send("open-external", url),
  claudeLog: (line) => ipcRenderer.send("claude:log", line),
  pathOf: (file) => webUtils.getPathForFile(file),
  saveDrop: (name, bytes) => ipcRenderer.invoke("drop:save", name, bytes),
  refreshUsage: () => ipcRenderer.send("usage:refresh"),
  settings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (changes) => ipcRenderer.invoke("settings:set", changes),
  revealSettings: () => ipcRenderer.send("settings:reveal"),
  onSettings: on("settings:changed"),
  setAppearance: (mode) => ipcRenderer.send("theme:appearance", mode),
  setWindowBg: (color) => ipcRenderer.send("theme:bg", color),
  onData: on("pty:data"),
  onExit: on("pty:exit"),
  onMessage: on("sock:message"),
  onProcs: on("procs"),
  onUsage: on("usage"),
  onSystem: on("system"),
  onCommand: on("command"),
  onFocusPane: on("focus-pane"),
  onWindowFocus: on("win:focus"),
  onSaveRequest: on("app:save-request"),
});
