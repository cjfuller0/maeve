// Maeve's main process: owns the window, the terminals' PTYs, the socket the `maeve`
// CLI and agent hooks talk to, process probes, usage collection and saving the session.
// The renderer owns the layout and sidebar state.
"use strict";
const { app, BrowserWindow, ipcMain, Menu, Notification, nativeTheme, shell: eshell, screen } = require("electron");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const pty = require("node-pty");

const claude = require("./claude");
const { validSid } = require("../shared/claude-session");
const procinfo = require("./procinfo");
const shellInt = require("./shell");
const session = require("./session");
const { gitInfo, PRCache, prLabel } = require("./git");
const { CICache } = require("./ci");
const { Usage } = require("./usage");
const { SystemMonitor, localModels } = require("./system");
const { buildMenu } = require("./menu");
const settingsFile = require("../shared/settings-file");
const { same, defaults } = require("../shared/settings");

const IS_MAC = process.platform === "darwin";
const HOME = os.homedir();

// ---------------------------------------------------------------- display backend
// Chromium's native Wayland backend can crash its GPU process (SIGILL, exit 132; seen with
// Electron 45 on an AMD RX 560), which leaves the terminals without WebGL. XWayland is
// solid. The backend is picked before this code runs, so it can only be chosen on the
// command line: on a Wayland session with XWayland, start again with --ozone-platform=x11.
// The installed app's launcher passes it already. MAEVE_OZONE=wayland|x11|headless picks
// one explicitly.
const OZONE = process.platform === "linux" && !process.argv.some((a) => a.startsWith("--ozone-platform"))
  ? process.env.MAEVE_OZONE || (process.env.WAYLAND_DISPLAY && process.env.DISPLAY ? "x11" : null)
  : null;
const RELAUNCHING = !!OZONE;
if (RELAUNCHING) {
  app.relaunch({ args: [...process.argv.slice(1), `--ozone-platform=${OZONE}`] });
  app.exit(0);
}

// ---------------------------------------------------------------- paths
if (process.env.MAEVE_STATE_DIR) app.setPath("userData", process.env.MAEVE_STATE_DIR);
const RUNTIME_DIR = process.env.MAEVE_RUNTIME_DIR
  || (process.env.XDG_RUNTIME_DIR && !IS_MAC ? path.join(process.env.XDG_RUNTIME_DIR, "maeve")
    : path.join(os.tmpdir(), `maeve-${process.getuid()}`));
const SOCK = path.join(RUNTIME_DIR, "maeve.sock");
const BIN_DIR = path.join(RUNTIME_DIR, "bin");
const SESSION_FILE = () => path.join(app.getPath("userData"), "session.json");
const CLAUDE_LOG = () => path.join(app.getPath("userData"), "claude-sessions.log");

// Settings: read at startup, and again whenever the file changes, whoever changed it
const SETTINGS_FILE = settingsFile.settingsPath();
let settings = { values: defaults(), problems: [] };

function resolveShell() {
  for (const s of [settings.values.shell, process.env.SHELL]) if (s && fs.existsSync(s)) return s;
  return IS_MAC ? "/bin/zsh" : "/bin/bash";
}

function which(name) {
  // an app started from the desktop often has a shorter PATH than the user's shell
  const own = [".local/bin", ".bun/bin", ".npm-global/bin", ".claude/local"].map((d) => path.join(HOME, d));
  for (const d of [...(process.env.PATH || "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", ...own]) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* next */
    }
  }
  return null;
}

// ---------------------------------------------------------------- state
let win = null;
let quitting = false;
let savedOnQuit = false;
const ptys = new Map(); // paneId -> {proc, pid}
const usage = new Usage();
let runningVendors = new Set();
let forceSlow = false; // a PR or CI lookup finished: refresh git info on the next tick
const prs = new PRCache(which("gh"), () => (forceSlow = true));
const ci = new CICache(which("gh"), () => (forceSlow = true));
let gitByPane = {};
let claudeSettings = null;

const send = (ch, ...args) => win && !win.isDestroyed() && win.webContents.send(ch, ...args);

// ---------------------------------------------------------------- setup
function installRuntime() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
  let cliPath = path.join(__dirname, "..", "cli", "maeve.js");
  if (app.isPackaged) cliPath = cliPath.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const { settings } = claude.install(BIN_DIR, { execPath: process.execPath, cliPath, sock: SOCK, runAsNode: true });
  claudeSettings = settings;
  shellInt.install(path.join(RUNTIME_DIR, "shell"));
}

// Claude sessions started under the old GTK Maeve keep its hooks when they are reattached,
// and those report to its socket: listen there too, when that Maeve isn't running.
const LEGACY_SOCK = process.platform === "linux" && process.env.XDG_RUNTIME_DIR && !process.env.MAEVE_RUNTIME_DIR
  ? path.join(process.env.XDG_RUNTIME_DIR, "maeve.sock") : null;
let legacyServing = false;

function serve() {
  listenOn(SOCK);
  if (LEGACY_SOCK) {
    // only if nothing answers there: the GTK Maeve may still be running
    const probe = net.createConnection(LEGACY_SOCK);
    probe.on("connect", () => probe.destroy());
    probe.on("error", () => {
      legacyServing = true;
      listenOn(LEGACY_SOCK);
    });
  }
}

function listenOn(sock) {
  try {
    fs.unlinkSync(sock);
  } catch {
    /* not there */
  }
  const srv = net.createServer((c) => {
    let buf = "";
    c.setEncoding("utf8");
    c.on("data", (d) => {
      buf += d;
      if (buf.length > 1 << 20) c.destroy();
    });
    c.on("end", () => {
      const msgs = [];
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        try {
          msgs.push(JSON.parse(line));
        } catch {
          /* bad line */
        }
      }
      // a hook's messages come as one batch, and one of them names the Claude session:
      // the app routes the batch by it, since a reattached session keeps the pane id
      // (and socket) it was started with, wherever it is now
      const sid = msgs.find((m) => m && m.cmd === "claude-session" && validSid(m.session_id))?.session_id;
      for (const m of msgs) {
        if (sid && m && typeof m === "object" && !m.session_id) m.session_id = sid;
        onMessage(m);
      }
    });
    c.on("error", () => {});
  });
  srv.on("error", (e) => console.error(`maeve: can't listen on ${sock}: ${e.message}`));
  srv.listen(sock, () => fs.chmodSync(sock, 0o600));
}

function onMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.cmd === "agent-limits") {
    usage.setLimits(String(msg.vendor || "claude"), msg.rate_limits);
    sendUsage();
    return;
  }
  if (msg.cmd === "claude-session") msg.transcript = claude.hasTranscript(msg.session_id);
  if (msg.cmd === "new" && win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  send("sock:message", msg);
}

// ---------------------------------------------------------------- window
/** The theme's colours, before the renderer loads: no flash of the wrong background. */
const savedBg = (s) => (/^#[0-9a-f]{6}$/i.test(s?.theme?.bg || "") ? s.theme.bg : "#1e2127");

function createWindow(saved) {
  const b = saved?.window;
  const onScreen = b && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
  });
  win = new BrowserWindow({
    width: b?.width || 1300,
    height: b?.height || 820,
    ...(onScreen ? { x: b.x, y: b.y } : {}),
    minWidth: 520,
    minHeight: 320,
    title: "Maeve",
    show: false,
    backgroundColor: IS_MAC ? "#00000000" : savedBg(saved),
    ...(IS_MAC
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 14 }, vibrancy: "sidebar", visualEffectState: "active" }
      : { autoHideMenuBar: true, icon: path.join(__dirname, "..", "..", "icons", "maeve.png") }),
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (b?.maximized) win.maximize();
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  win.once("ready-to-show", () => win.show());
  win.on("focus", () => send("win:focus", true));
  win.on("blur", () => send("win:focus", false));
  win.on("close", (e) => {
    if (savedOnQuit) return;
    e.preventDefault();
    requestSaveThenQuit();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    e.preventDefault();
    openExternal(url);
  });
}

function openExternal(url) {
  if (/^(https?|mailto):/i.test(url)) eshell.openExternal(url);
}

/** Ask the renderer for the session, save it, then quit for real. */
function requestSaveThenQuit() {
  if (quitting) return;
  quitting = true;
  send("app:save-request");
  setTimeout(finishQuit, 1500); // renderer hung: quit anyway with the last autosave
}

function finishQuit() {
  if (savedOnQuit) return;
  savedOnQuit = true;
  for (const { proc } of ptys.values()) {
    try {
      proc.kill("SIGHUP");
    } catch {
      /* gone */
    }
  }
  app.quit();
}

function writeSession(data) {
  if (!data || !win) return;
  data.window = { ...win.getNormalBounds(), maximized: win.isMaximized() };
  try {
    session.save(SESSION_FILE(), data);
  } catch (e) {
    console.error("maeve: could not save session:", e.message);
  }
}

// ---------------------------------------------------------------- ptys
function spawnPane({ paneId, cwd, run, cols, rows }) {
  if (ptys.has(paneId)) return;
  const dir = cwd && fs.existsSync(cwd) ? cwd : HOME;
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("ELECTRON_") || k === "CHROME_DESKTOP") delete env[k];
  Object.assign(env, {
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    TERM_PROGRAM: "maeve",
    TERM_PROGRAM_VERSION: app.getVersion(),
    MAEVE_SURFACE: paneId,
    MAEVE_SOCKET: SOCK,
    MAEVE_CLAUDE_SETTINGS: claudeSettings || "",
  });
  if (IS_MAC && !env.LANG) env.LANG = "en_US.UTF-8";
  const spec = shellInt.spawnSpec(resolveShell(), {
    integrationDir: path.join(RUNTIME_DIR, "shell"), binDir: BIN_DIR, login: IS_MAC, env,
  });
  let proc;
  try {
    proc = pty.spawn(spec.file, spec.args, { name: "xterm-256color", cols: cols || 80, rows: rows || 24, cwd: dir, env: spec.env });
  } catch (e) {
    send("pty:data", paneId, `\r\nmaeve: could not start ${spec.file}: ${e.message}\r\n`);
    return;
  }
  ptys.set(paneId, { proc, pid: proc.pid });
  // batch output per frame: many small writes are the main cost with busy agents
  let pending = "";
  let timer = null;
  proc.onData((d) => {
    pending += d;
    if (!timer) {
      timer = setTimeout(() => {
        send("pty:data", paneId, pending);
        pending = "";
        timer = null;
      }, 4);
    }
  });
  proc.onExit(() => {
    ptys.delete(paneId);
    if (timer) {
      clearTimeout(timer);
      send("pty:data", paneId, pending);
    }
    if (!quitting) send("pty:exit", paneId);
  });
  if (run) setTimeout(() => proc.write(run + "\r"), 50);
}

// ---------------------------------------------------------------- probes
// every second: foreground commands; every 3s: cwd, ports, git, running agents
let ticks = 0;
async function tick() {
  ticks++;
  if (!win || quitting || !ptys.size) return;
  const table = await procinfo.psTable();
  const panes = {};
  const vendors = new Set();
  const slow = ticks % 3 === 1 || forceSlow;
  forceSlow = false;
  const shells = [...ptys].map(([id, { pid }]) => [id, pid]);
  const cwdMap = slow ? await procinfo.cwds(shells.map(([, pid]) => pid)) : null;
  const allPids = [];
  const mine = {};
  for (const [id, pid] of shells) {
    const desc = procinfo.descendants(pid, table);
    mine[id] = desc;
    allPids.push(...desc);
    const names = new Set();
    const paneVendors = new Set();
    for (const d of desc) {
      const p = table.procs.get(d);
      if (!p) continue;
      const [name] = procinfo.programOf(p.args);
      if (name) names.add(name);
      const v = procinfo.vendorOf(p.args);
      if (v) {
        paneVendors.add(v);
        vendors.add(v);
      }
    }
    panes[id] = { fg: procinfo.foreground(pid, table), procs: [...names], vendors: [...paneVendors] };
    if (cwdMap && cwdMap.has(pid)) panes[id].cwd = cwdMap.get(pid);
  }
  if (slow) {
    // sockets Maeve itself holds (e.g. a debugging port) can leak into a pane's shell:
    // those are not the pane's
    const ports = await procinfo.listeningPorts([...allPids, process.pid]);
    const inherited = new Set(ports.get(process.pid) || []);
    gitByPane = {};
    for (const [id] of shells) {
      const ps = new Set();
      for (const d of mine[id]) for (const port of ports.get(d) || []) if (!inherited.has(port)) ps.add(port);
      panes[id].ports = [...ps].sort((a, b) => a - b);
      if (panes[id].cwd) {
        const gi = gitInfo(panes[id].cwd);
        gitByPane[id] = gi ? { branch: gi.branch, 
          pr: settings.values["show-git"] ? prLabel(prs.get(gi.root, gi.branch)) : null,
          ci: settings.values["show-ci"] ? ci.get(gi.root, gi.branch) : null,
        } : null;
      }
    }
    panes.__git = gitByPane;
  }
  const changed = [...vendors].sort().join() !== [...runningVendors].sort().join();
  runningVendors = vendors;
  send("procs", panes);
  if (changed) sendUsage();
}

// ---------------------------------------------------------------- system monitor
const monitor = new SystemMonitor({ nvidiaSmi: which("nvidia-smi") });
let sampling = false;

async function sendSystem() {
  const { "show-system": show, "show-gpu": gpu } = settings.values;
  if (!show || sampling || quitting || !win || win.isDestroyed() || win.isMinimized()) return;
  sampling = true;
  try {
    const models = gpu === "never" ? [] : localModels(await procinfo.psTable());
    send("system", { ...await monitor.sample({ gpu: gpu === "always" || models.length > 0 }), models });
  } finally {
    sampling = false;
  }
}

// ---------------------------------------------------------------- usage
const VENDOR_COMMANDS = { claude: "claude", codex: "codex", cursor: "cursor-agent", gemini: "gemini", copilot: "copilot" };
let scanning = false;
let scanned = false;

async function sendUsage() {
  const show = () => send("usage", {
    ...usage.summary(settings.values["usage-period"]),
    loading: !scanned,
    running: [...runningVendors],
    installed: Object.keys(VENDOR_COMMANDS).filter((v) => which(VENDOR_COMMANDS[v])),
  });
  show(); // what is known now; the logs can take a moment
  if (scanning) return;
  scanning = true;
  try {
    await usage.scan();
  } catch (e) {
    console.error("maeve: usage scan failed:", e.message);
  } finally {
    scanning = false;
    scanned = true;
  }
  show();
}

// ---------------------------------------------------------------- settings
function settingsState() {
  return {
    ...settings, path: SETTINGS_FILE, displayPath: settingsFile.tilde(SETTINGS_FILE),
    dataPath: settingsFile.tilde(app.getPath("userData")),
  };
}

function reloadSettings() {
  const next = settingsFile.load(SETTINGS_FILE);
  if (same(next, settings)) return;
  const usageChanged = next.values["usage-period"] !== settings.values["usage-period"];
  settings = next;
  forceSlow = true;
  send("settings:changed", settingsState());
  if (usageChanged) sendUsage();
}

function startSettings(saved) {
  try {
    // themes chosen before there was a settings file
    const t = saved?.theme || {};
    settingsFile.ensure(SETTINGS_FILE, {
      ...(["system", "light"].includes(t.appearance) ? { appearance: t.appearance } : {}),
      ...(typeof t.dark === "string" ? { "dark-theme": t.dark } : {}),
      ...(typeof t.light === "string" ? { "light-theme": t.light } : {}),
    });
  } catch (e) {
    console.error("maeve: could not create the settings file:", e.message);
  }
  settings = settingsFile.load(SETTINGS_FILE);
  // polling the path copes with editors that replace the file, and with symlinks
  fs.watchFile(SETTINGS_FILE, { interval: 700 }, reloadSettings);
}

// ---------------------------------------------------------------- ipc
function wireIpc() {
  ipcMain.handle("session:load", () => {
    const data = session.load(SESSION_FILE(), { importLegacy: !process.env.MAEVE_NO_LEGACY });
    return data ? session.withRestoreCommands(data) : null;
  });
  ipcMain.on("session:save", (_e, data) => writeSession(data));
  ipcMain.on("session:final", (_e, data) => {
    writeSession(data);
    finishQuit();
  });
  // `maeve DIR` starts the app with --cwd=DIR: open a workspace there
  const openArg = process.argv.find((a) => a.startsWith("--cwd="));
  const openCwd = openArg ? openArg.slice(6) : null;
  ipcMain.handle("env", () => ({
    platform: process.platform, home: HOME, font: process.env.MAEVE_FONT || null, cwd: process.cwd(),
    openCwd: openCwd && fs.existsSync(openCwd) ? openCwd : null,
  }));
  ipcMain.on("pty:spawn", (_e, opts) => spawnPane(opts));
  ipcMain.on("pty:write", (_e, id, data) => ptys.get(id)?.proc.write(data));
  ipcMain.on("pty:resize", (_e, id, cols, rows) => {
    try {
      ptys.get(id)?.proc.resize(Math.max(cols, 2), Math.max(rows, 1));
    } catch {
      /* exited */
    }
  });
  ipcMain.on("pty:hangup", (_e, id) => {
    const p = ptys.get(id);
    if (!p) return send("pty:exit", id);
    try {
      process.kill(p.pid, "SIGHUP");
    } catch {
      send("pty:exit", id);
    }
  });
  ipcMain.handle("menu:popup", (_e, items) => new Promise((resolve) => {
    let chosen = null;
    const toTemplate = (list) => list.map((it) => (it === null ? { type: "separator" } : {
      label: it.label,
      enabled: it.enabled !== false,
      ...(it.submenu ? { submenu: toTemplate(it.submenu) } : { click: () => (chosen = it.id) }),
    }));
    Menu.buildFromTemplate(toTemplate(items)).popup({ window: win, callback: () => setTimeout(() => resolve(chosen), 0) });
  }));
  ipcMain.on("notify", (_e, { title, body, paneId }) => {
    if (!settings.values["desktop-notifications"] || !Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: !settings.values["notification-sound"] });
    n.on("click", () => {
      win.show();
      win.focus();
      send("focus-pane", paneId);
    });
    n.show();
  });
  ipcMain.on("badge", (_e, count) => {
    if (IS_MAC) app.dock?.setBadge(count ? String(count) : "");
    else app.setBadgeCount(count);
  });
  ipcMain.on("open-external", (_e, url) => openExternal(url));
  ipcMain.on("claude:log", (_e, line) => {
    try {
      const f = CLAUDE_LOG();
      if (fs.existsSync(f) && fs.statSync(f).size > 200_000) fs.renameSync(f, `${f}.1`);
      fs.appendFileSync(f, `${new Date().toTimeString().slice(0, 8)} ${line}\n`);
    } catch {
      /* best effort */
    }
  });
  // something dropped on a terminal that isn't a file on disk, e.g. from a web page
  ipcMain.handle("drop:save", (_e, name, bytes) => {
    const dir = path.join(RUNTIME_DIR, "dropped");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe = path.basename(String(name || "file")).replace(/[^\w.-]/g, "_").replace(/^\.+/, "").slice(-80) || "file";
    const file = path.join(fs.mkdtempSync(path.join(dir, "d-")), safe);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    return file;
  });
  ipcMain.on("usage:refresh", () => sendUsage());
  ipcMain.handle("settings:get", settingsState);
  ipcMain.handle("settings:set", (_e, changes) => {
    let error = null;
    try {
      settingsFile.change(SETTINGS_FILE, changes);
    } catch (e) {
      error = e.message;
    }
    reloadSettings();
    return { ...settingsState(), error };
  });
  ipcMain.on("settings:reveal", () => eshell.showItemInFolder(SETTINGS_FILE));
  ipcMain.on("theme:appearance", (_e, mode) => {
    if (["system", "light", "dark"].includes(mode) && nativeTheme.themeSource !== mode) nativeTheme.themeSource = mode;
  });
  ipcMain.on("theme:bg", (_e, color) => {
    if (!IS_MAC && win && /^#[0-9a-f]{6}$/i.test(color)) win.setBackgroundColor(color);
  });
}

// ---------------------------------------------------------------- lifecycle
if (RELAUNCHING) {
  // on the way out: the relaunched process does everything
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.whenReady().then(() => {
    installRuntime();
    serve();
    wireIpc();
    Menu.setApplicationMenu(buildMenu((cmd, arg) => send("command", cmd, arg)));
    const saved = session.load(SESSION_FILE(), { importLegacy: !process.env.MAEVE_NO_LEGACY });
    startSettings(saved);
    nativeTheme.themeSource = settings.values.appearance;
    createWindow(saved);
    setInterval(() => tick().catch((e) => console.error("maeve: tick:", e.message)), 1000);
    setInterval(sendUsage, 30_000);
    setInterval(() => sendSystem().catch((e) => console.error("maeve: system monitor:", e.message)), 2000);
    win.webContents.once("did-finish-load", () => setTimeout(sendUsage, 500));
  });
  app.on("before-quit", (e) => {
    if (savedOnQuit) return;
    e.preventDefault();
    requestSaveThenQuit();
  });
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => requestSaveThenQuit());
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => {
    for (const sock of [SOCK, legacyServing ? LEGACY_SOCK : null]) {
      try {
        if (sock) fs.unlinkSync(sock);
      } catch {
        /* gone */
      }
    }
  });
}
