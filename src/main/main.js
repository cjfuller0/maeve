// Maeve's main process: owns the window, the link to the terminals' keeper, the socket the `maeve`
// CLI and agent hooks talk to, process probes, usage collection and saving the session.
// The renderer owns the layout and sidebar state.
"use strict";
const { execFile, spawn } = require("child_process");
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, globalShortcut, nativeTheme, shell: eshell, screen } = require("electron");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const claude = require("./claude");
const agentHooks = require("./agent-hooks");
const { validSid } = require("../shared/claude-session");
const procinfo = require("./procinfo");
const shellInt = require("./shell");
const session = require("./session");
const { gitInfo, githubRepo, PRCache, prLabel } = require("./git");
const { claudeMessages, firstWords } = require("../cli/maeve");
const { CICache } = require("./ci");
const { Usage } = require("./usage");
const { CodexTurns } = require("./codex-log");
const { History } = require("./history");
const { TicketWatch } = require("./tickets");
const { Ptys } = require("./ptys");
const { Remotes, validHost, knownHosts } = require("./remote");
const { SystemMonitor, localModels } = require("./system");
const browser = require("./browser");
const review = require("./review");
const land = require("./land");
const { Opinions } = require("./opinion");
const { Phone } = require("./phone");
const { Allowed } = require("./setup");
const doctor = require("../shared/doctor");
const files = require("./files");
const { Screens } = require("./screens");
const { buildMenu } = require("./menu");
const settingsFile = require("../shared/settings-file");
const { same, defaults, fromAppearance } = require("../shared/settings");
const { fullScreenKeys, pressed, shortcuts, IN_BROWSER } = require("../shared/keys");
const { themesIn } = require("../shared/ghostty");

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

const which = (name) => doctor.find(name);

// ---------------------------------------------------------------- state
let win = null; // the main window: the one that drops down, and is there first
// every window, by its webContents' id: {w, data: its part of the session, ...}
const wins = new Map();
const homes = new Map(); // pane id -> the window its terminal shows in, by that id
let lastFront = null;
let quitting = false;
let savedOnQuit = false;
// the terminals live in a process of their own, which outlives this one
const ptys = new Ptys({ dir: path.join(RUNTIME_DIR, "terminals") });
// and those of ssh workspaces, in one on their server
const remotes = new Remotes(() => ({
  ssh: process.env.MAEVE_SSH || "ssh",
  env: { SSH_ASKPASS: ASKPASS, SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY || ":0", MAEVE_SOCKET: SOCK },
}));
const ASKPASS = path.join(RUNTIME_DIR, "askpass");
let fullScreenProgram = false; // the focused pane runs vim or the like
let menuOpen = false;
let stopOnQuit = false; // "Quit and Stop Everything"
const usage = new Usage({ file: path.join(app.getPath("userData"), "limits.json") });
let runningVendors = new Set();
let forceSlow = false; // a PR or CI lookup finished: refresh git info on the next tick
const prs = new PRCache(which("gh"), () => (forceSlow = true));
const phone = new Phone({ dir: app.getPath("userData"), ask: (msg) => request(msg) });
const setPhone = () => phone.set(settings.values.phone, settings.values["phone-port"], ...(process.env.MAEVE_PHONE_ADDRESS && settings.values.phone !== "off" ? [process.env.MAEVE_PHONE_ADDRESS] : [])).catch((e) => console.error("maeve: phone:", e.message));
const opinions = new Opinions((name) => which(name));
const ci = new CICache(which("gh"), () => (forceSlow = true));
let gitByPane = {};
let claudeSettings = null;

const tellWin = (w, ch, ...args) => w && !w.isDestroyed() && w.webContents.send(ch, ...args);
const send = (ch, ...args) => { for (const { w } of wins.values()) tellWin(w, ch, ...args); };
/** To the window a terminal is in. */
const sendTo = (id, ch, ...args) => (wins.has(homes.get(id)) ? tellWin(wins.get(homes.get(id)).w, ch, ...args) : send(ch, ...args));
/** The window in use, or used last. */
const front = () => wins.get(lastFront)?.w || win;

// ---------------------------------------------------------------- setup
function installRuntime() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
  let cliPath = path.join(__dirname, "..", "cli", "maeve.js");
  if (app.isPackaged) cliPath = cliPath.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const { settings, maeveCmd } = claude.install(BIN_DIR, { execPath: process.execPath, cliPath, sock: SOCK, runAsNode: true });
  agentHooks.install(BIN_DIR, maeveCmd);
  claudeSettings = settings;
  shellInt.install(path.join(RUNTIME_DIR, "shell"));
  // ssh runs this for passwords, passphrases and unknown hosts: it asks in a dialog
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(ASKPASS, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} ${q(cliPath)} askpass "$1"\n`, { mode: 0o700 });
}

function serve(sock) {
  try {
    fs.unlinkSync(sock);
  } catch {
    /* not there */
  }
  const srv = net.createServer({ allowHalfOpen: true }, (c) => {
    let buf = "";
    c.setEncoding("utf8");
    c.on("data", (d) => {
      buf += d;
      if (buf.length > 1 << 20) c.destroy();
    });
    c.on("end", async () => {
      const msgs = jsonLines(buf);
      if (msgs[0]?.cmd === "events") {
        listeners.add(c);
        c.on("close", () => listeners.delete(c));
        return;
      }
      if (msgs.length === 1 && msgs[0]?.reply) {
        const result = await request(msgs[0], c);
        if (!c.destroyed) c.write(JSON.stringify(result));
      } else onBatch(msgs);
      c.end();
    });
    c.on("error", () => {});
  });
  srv.on("error", (e) => console.error(`maeve: can't listen on ${sock}: ${e.message}`));
  srv.listen(sock, () => fs.chmodSync(sock, 0o600));
}

function jsonLines(text) {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return []; // bad line
    }
  });
}

function raise(w = front()) {
  if (!w || w.isDestroyed()) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

/** `maeve events`: connections that hear what happens, as JSON lines. */
const listeners = new Set();
function tellListeners(ev) {
  if (!listeners.size) return;
  const line = `${JSON.stringify({ time: new Date().toISOString(), ...ev })}\n`;
  for (const c of listeners) c.write(line);
}

/** Pass on a message that wants an answer (see src/renderer/control.js). */
const asked = new Map(); // number -> resolve
let asks = 0;
function askWindow(w, msg, c = null) {
  return new Promise((resolve) => {
    if (!w || w.isDestroyed()) return resolve({ error: "Maeve is closing" });
    const n = ++asks;
    asked.set(n, resolve);
    const gone = () => { asked.delete(n); resolve({ error: "that window was closed" }); };
    c?.on("close", gone);
    w.once("closed", gone);
    tellWin(w, "sock:request", n, msg);
  });
}

async function request(msg, c) {
  // the window with the pane it is about first, then the one in use, then the others
  const at = [homes.get(msg.pane), homes.get(msg.from), front()?.webContents.id, ...wins.keys()].filter((id) => wins.has(id));
  const order = [...new Set(at)].map((id) => wins.get(id).w);
  if (msg.cmd === "list" || msg.cmd === "ready") {
    const all = await Promise.all(order.map((w) => askWindow(w, msg, c)));
    return all.find((r) => r.error) || { ok: all.flatMap((r) => r.ok) };
  }
  let first = null;
  for (const w of order.length ? order : [null]) {
    const r = await askWindow(w, msg, c);
    first ||= r;
    if (r.elsewhere) continue; // not one of its panes
    if (!r.error && (msg.cmd === "new" && !msg.background || msg.cmd === "focus")) raise(w);
    return r;
  }
  return first;
}

/** One connection's messages. */
function onBatch(msgs) {
  // a hook's messages come as one batch, and one of them names the Claude session:
  // the app routes the batch by it, since a reattached session keeps the pane id
  // (and socket) it was started with, wherever it is now
  const sid = msgs.find((m) => m && m.cmd === "claude-session" && validSid(m.session_id))?.session_id;
  for (const m of msgs) {
    if (sid && m && typeof m === "object" && !m.session_id) m.session_id = sid;
    onMessage(m);
  }
}

/** What agents' hooks had to say while Maeve was closed; see keepForLater in the CLI. */
function readMissed() {
  const file = path.join(RUNTIME_DIR, "missed.jsonl");
  try {
    const text = fs.readFileSync(file, "utf8");
    fs.rmSync(file);
    jsonLines(text).forEach((batch) => Array.isArray(batch) && onBatch(batch));
  } catch (e) {
    if (e.code !== "ENOENT") console.error("maeve: missed messages:", e.message);
  }
}

function onMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.cmd === "toggle") return toggleWindow();
  if (msg.cmd === "agent-limits") {
    usage.setLimits(String(msg.vendor || "claude"), msg.rate_limits, undefined, String(msg.surface || ""));
    sendUsage();
    return;
  }
  if (msg.cmd === "claude-session") msg.transcript = msg.remote ? !!msg.transcript : claude.hasTranscript(msg.session_id);
  send("sock:message", msg);
}

// ---------------------------------------------------------------- window
/** The theme's colours, before the renderer loads: no flash of the wrong background. */
const savedBg = (s) => (/^#[0-9a-f]{6}$/i.test(s?.theme?.bg || "") ? s.theme.bg : "#1e2127");

/** Whether windows were made to let the desktop through: that can't change later. */
let seeThrough = false;

/** A window with a part of the session. extra: beside the main one. */
function createWindow(saved, extra = false) {
  const b = saved?.window;
  const onScreen = b && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
  });
  const w = new BrowserWindow({
    width: b?.width || 1300,
    height: b?.height || 820,
    ...(onScreen ? { x: b.x, y: b.y } : {}),
    minWidth: 520,
    minHeight: 320,
    title: "Maeve",
    show: false,
    backgroundColor: IS_MAC || seeThrough ? "#00000000" : savedBg(saved),
    ...(seeThrough ? { transparent: true } : {}),
    ...(IS_MAC
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 14 }, vibrancy: "sidebar", visualEffectState: "active" }
      : { autoHideMenuBar: true, icon: path.join(__dirname, "..", "..", "icons", "maeve.png") }),
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true, // browser panes; see src/main/browser.js for what they may do
    },
  });
  const id = w.webContents.id;
  const entry = { w, data: saved, unread: 0 };
  wins.set(id, entry);
  if (!extra) win = w;
  w.on("closed", () => {
    wins.delete(id);
    if (lastFront === id) lastFront = null;
    entry.closed?.();
  });
  browser.guard(w, () => {
    const keys = shortcuts(IS_MAC, settings.values.shortcuts);
    return Object.fromEntries(IN_BROWSER.map((c) => [c, keys[c]]));
  }, (msg) => askWindow(w, msg));
  if (b?.maximized) w.maximize();
  w.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  w.once("ready-to-show", () => w.show());
  w.on("focus", () => { lastFront = id; tellWin(w, "win:focus", true); });
  w.on("blur", () => {
    tellWin(w, "win:focus", false);
    if (w !== win) return;
    // a moment later: a menu or dialog of our own isn't leaving
    if (isDropdown() && settings.values["dropdown-hides"]) {
      setTimeout(() => win && !quitting && isDropdown() && !BrowserWindow.getFocusedWindow() && !win.webContents.isDevToolsFocused() && !menuOpen && win.hide(), 150);
    }
  });
  if (!extra && isDropdown()) applyWindowStyle();
  // keys that a full-screen program is to get, not the menu
  w.webContents.on("before-input-event", (_e, input) => {
    if (input.type !== "keyDown") return;
    const e = { key: input.key, code: input.code, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta };
    w.webContents.setIgnoreMenuShortcuts(fullScreenProgram && fullScreenKeys(IS_MAC, settings.values["full-screen-keys"], settings.values.shortcuts).some((k) => pressed(e, k)));
  });
  w.on("close", (e) => {
    if (savedOnQuit || entry.leaving === "done") return;
    e.preventDefault();
    if (wins.size === 1 || quitting) return requestSaveThenQuit();
    // others stay open: what is in this one goes on in another
    if (entry.leaving) return;
    entry.leaving = "asked";
    tellWin(w, "app:save-request");
    setTimeout(() => leave(entry), 1500); // it hangs: with what it saved last
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    e.preventDefault();
    openExternal(url);
  });
  return w;
}

/** Close a window that isn't the last, after handing its workspaces to another. */
function leave(entry) {
  if (entry.leaving === "done" || quitting) return;
  entry.leaving = "done";
  const { w, data } = entry;
  const heir = w !== win ? win : [...wins.values()].find((x) => x !== entry && !x.leaving)?.w;
  if (!heir) return requestSaveThenQuit();
  if (w === win) {
    win = heir;
    if (isDropdown()) applyWindowStyle();
  }
  // only once its terminals have nobody watching them there
  entry.closed = () => ((data?.groups || []).some((g) => g.workspaces?.length) || data?.archived?.length) && tellWin(heir, "win:adopt", data.groups || [], data.archived || []);
  w.destroy();
}

function openExternal(url) {
  if (/^(https?|mailto):/i.test(url)) eshell.openExternal(url);
}

/** Ask the renderer for the session, save it, then quit for real. */
function requestSaveThenQuit() {
  if (quitting) return;
  quitting = true;
  for (const x of wins.values()) x.final = false;
  send("app:save-request");
  setTimeout(finishQuit, 1500); // renderer hung: quit anyway with the last autosave
}

function finishQuit() {
  if (savedOnQuit) return;
  savedOnQuit = true;
  if (stopOnQuit || !settings.values["keep-running"]) {
    ptys.stopAll();
    remotes.stopAll();
  }
  app.quit();
}

/** The session: the main window's, with the others' in `windows`. */
function writeSession(from, data) {
  const entry = wins.get(from);
  if (!data || !entry) return;
  // the last shell exited: start again next time where it was
  if (wins.size === 1 && !(data.groups || []).some((g) => g.workspaces?.length)) return;
  delete data.windows;
  const { w } = entry;
  data.window = { ...((w === win && normalBounds) || w.getNormalBounds()), maximized: w.isMaximized() };
  entry.data = data;
  const main = wins.get(win.webContents.id)?.data;
  if (!main) return;
  const windows = [...wins.values()].filter((x) => x.w !== win && x.data).map((x) => x.data);
  try {
    session.save(SESSION_FILE(), windows.length ? { ...main, windows } : { ...main, windows: undefined });
  } catch (e) {
    console.error("maeve: could not save session:", e.message);
  }
}

// ---------------------------------------------------------------- ptys
function spawnPane({ paneId, cwd, run, cols, rows, ssh, claude: sid }) {
  if (ssh) {
    if (validHost(ssh)) remotes.open(ssh, { id: paneId, cwd, run, cols, rows, claude: sid });
    else sendTo(paneId, "pty:data", paneId, `\r\nmaeve: "${ssh}" is not a host for ssh\r\n`);
    return;
  }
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
  ptys.open({ id: paneId, file: spec.file, args: spec.args, cwd: dir, env: spec.env, cols: cols || 80, rows: rows || 24, run });
}

function wirePtys() {
  ptys.on("data", (id, data, replay) => { lastOutput = Date.now(); sendTo(id, "pty:data", id, data, replay); });
  ptys.on("started", (id, info) => sendTo(id, "pty:started", id, info));
  ptys.on("failed", (id, message) => sendTo(id, "pty:data", id, `\r\nmaeve: ${message}\r\n`));
  ptys.on("exit", (id) => !quitting && sendTo(id, "pty:exit", id));
  ptys.on("guest", (id, cols, rows) => sendTo(id, "pty:guest", id, cols, rows));
  remotes.on("data", (id, data, replay) => { lastOutput = Date.now(); sendTo(id, "pty:data", id, data, replay); });
  remotes.on("started", (id, info) => sendTo(id, "pty:started", id, info));
  remotes.on("exit", (id) => !quitting && sendTo(id, "pty:exit", id));
  remotes.on("info", onRemoteInfo);
  remotes.on("said", onRemoteSaid);
  remotes.on("sys", (host, data) => send("system:host", host, data));
  remotes.on("state", async (host, state, h) => {
    if (state.state === "connected" && proxied.has(host)) await browser.through(host, h.proxy);
    send("remote:state", host, state);
  });
}

// ---------------------------------------------------------------- probes
// every second: foreground commands; every 3s: cwd, ports, git, running agents
let ticks = 0;
let lastOutput = 0;
const proxied = new Set(); // ssh hosts with browser panes
let remoteVendors = new Map(); // pane id -> vendors
const codexTurns = new CodexTurns();
/** The repository each pane's agent last worked in: it can be started in one folder, and
 * then go to another without its terminal following. */
const agentDirs = new Map();
function agentDir(id, dir) {
  if (dir && agentDirs.get(id) !== dir && gitInfo(dir)) agentDirs.set(id, dir);
}
let codexLogs = new Map(); // pane id -> its Codex conversation's log

/** What a terminal runs, from a process table. */
function describe(pid, table) {
  const desc = procinfo.descendants(pid, table);
  const names = new Set();
  const paneVendors = new Set();
  let other = null;
  for (const d of desc) {
    const p = table.procs.get(d);
    if (!p) continue;
    const [name] = procinfo.programOf(p.args);
    if (name) names.add(name);
  }
  for (const d of procinfo.agentPids(pid, table)) {
    const { args } = table.procs.get(d);
    const v = procinfo.vendorOf(args);
    paneVendors.add(v);
    if (v === "other") other ||= procinfo.otherName(args);
  }
  return { desc, info: { fg: procinfo.foreground(pid, table), procs: [...names], vendors: [...paneVendors], ...(other ? { other } : {}) } };
}

/** What a program on a server says about its own terminal: Claude's hooks, and the few
 * commands that only show something. A server gets no other say here: not another
 * terminal, not a file, and nothing that runs. */
const MAY_SAY = new Set(["notify", "set-status", "clear-status", "set-progress", "clear-progress"]);
function onRemoteSaid({ id, event, argv }) {
  if (event && typeof event === "object") {
    for (const m of claudeMessages(event, id)) onMessage(m.cmd === "claude-session" ? { ...m, transcript: !!event.maeve_transcript, remote: true } : m);
  } else if (Array.isArray(argv) && argv.every((a) => typeof a === "string") && MAY_SAY.has(argv[0]) && !argv.some((a) => /^--(surface|socket)\b/.test(a))) {
    execFile(path.join(BIN_DIR, "maeve"), argv, { timeout: 5000, env: { PATH: process.env.PATH, HOME, MAEVE_SOCKET: SOCK, MAEVE_SURFACE: id } }, () => {});
  }
}

function onRemoteInfo({ ps, panes }) {
  if (quitting) return;
  const table = procinfo.parsePs(ps);
  const out = { __git: {} };
  for (const [id, p] of Object.entries(panes)) {
    out[id] = { ...describe(p.pid, table).info, cwd: p.cwd, ports: procinfo.servers(Object.keys(p.ports), table, (pid) => p.ports[pid]) };
    // GitHub is asked from here, where gh is signed in
    const repo = githubRepo(p.origin);
    out.__git[id] = p.branch ? {
      branch: p.branch,
      pr: repo && settings.values["show-git"] ? prLabel(prs.get(null, p.branch, repo)) : null,
      ci: repo && p.flows && settings.values["show-ci"] ? ci.get(null, p.branch, repo) : null,
    } : null;
    remoteVendors.set(id, out[id].vendors);
  }
  send("procs", out);
}

async function tick() {
  ticks++;
  if (!win || quitting) return;
  // nothing was typed or printed lately: what runs hasn't changed much either
  const quiet = Date.now() - lastOutput > 5000 && !forceSlow;
  if (quiet && ticks % 3 !== 1) return;
  if (quiet && ![...wins.values()].some(({ w }) => w.isVisible()) && ticks % 15 !== 1) return;
  remotes.askInfo();
  remoteVendors = new Map([...remoteVendors].filter(([id]) => remotes.has(id)));
  if (!ptys.pids().length && !remoteVendors.size && !runningVendors.size) return;
  const table = await procinfo.psTable();
  const panes = {};
  const vendors = new Set([...remoteVendors.values()].flat());
  const slow = ticks % 3 === 1 || forceSlow;
  forceSlow = false;
  const shells = ptys.pids();
  const cwdMap = slow ? await procinfo.cwds(shells.map(([, pid]) => pid)) : null;
  const allPids = [];
  const mine = {};
  for (const [id, pid] of shells) {
    const { desc, info } = describe(pid, table);
    mine[id] = desc;
    allPids.push(...desc);
    info.vendors.forEach((v) => vendors.add(v));
    panes[id] = info;
    if (cwdMap && cwdMap.has(pid)) panes[id].cwd = cwdMap.get(pid);
  }
  if (slow) {
    // sockets Maeve itself holds (e.g. a debugging port) can leak into a pane's shell:
    // those are not the pane's
    const own = [process.pid, ...[...ptys.keepers].map((k) => k.pid)];
    const ports = await procinfo.listeningPorts([...allPids, ...own]);
    const inherited = new Set(own.flatMap((pid) => ports.get(pid) || []));
    gitByPane = {};
    for (const [id] of shells) {
      const log = panes[id].vendors.includes("codex") ? await procinfo.codexSession(mine[id], table) : null;
      panes[id].codex = log?.id || null;
      if (log) codexLogs.set(id, log.file);
      else codexLogs.delete(id);
      panes[id].ports = procinfo.servers(mine[id], table, (d) => ports.get(d), inherited);
      if (log) agentDir(id, codexTurns.dirOf(log.file));
      if (!panes[id].vendors.length) agentDirs.delete(id);
      if (panes[id].cwd) {
        const gi = gitInfo(panes[id].cwd) || (agentDirs.has(id) ? gitInfo(agentDirs.get(id)) : null);
        gitByPane[id] = gi ? { branch: gi.branch, 
          pr: settings.values["show-git"] ? prLabel(prs.get(gi.root, gi.branch)) : null,
          ci: settings.values["show-ci"] ? ci.get(gi.root, gi.branch) : null,
        } : null;
      }
    }
    panes.__git = gitByPane;
  }
  codexLogs = new Map([...codexLogs].filter(([id]) => panes[id]));
  codexTurns.keepOnly(new Set(codexLogs.values()));
  for (const [id, file] of codexLogs) {
    const turn = codexTurns.look(file);
    if (turn) panes[id].turn = { ...turn, text: firstWords(turn.text) };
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
  if (!show || sampling || quitting || [...wins.values()].every(({ w }) => w.isDestroyed() || w.isMinimized())) return;
  sampling = true;
  remotes.askSys(gpu !== "never");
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

function runCommand(cmd, arg) {
  if (cmd !== "quit-stop") return tellWin(front(), "command", cmd, arg);
  stopOnQuit = true;
  requestSaveThenQuit();
}

/** The menu's shortcuts, and the one that works everywhere. */
function applyKeys() {
  Menu.setApplicationMenu(buildMenu(runCommand, settings.values));
  globalShortcut.unregisterAll();
  const everywhere = settings.values["global-shortcut"];
  try {
    if (everywhere && !globalShortcut.register(everywhere, toggleWindow)) console.error(`maeve: ${everywhere} is taken by another program`);
  } catch (e) {
    console.error(`maeve: global-shortcut: ${e.message}`);
  }
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) return win.hide();
  if (isDropdown()) placeDropdown();
  raise(isDropdown() ? win : front());
}

// ---- dropdown: along the top of the screen the pointer is on
let normalBounds = null; // where the window was before
const isDropdown = () => settings.values["window-style"] === "dropdown";

function placeDropdown() {
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  if (win.isMaximized()) win.unmaximize();
  win.setBounds({ x: a.x, y: a.y, width: a.width, height: Math.round((a.height * settings.values["dropdown-height"]) / 100) });
}

function applyWindowStyle() {
  if (!win) return;
  const on = isDropdown();
  if (on) {
    normalBounds ||= win.getNormalBounds();
    placeDropdown();
  } else if (normalBounds) {
    // macOS remembers the size that was asked for, even one larger than the screen
    const { workArea: a } = screen.getDisplayMatching(normalBounds);
    win.setBounds(IS_MAC ? { ...normalBounds, width: Math.min(normalBounds.width, a.width), height: Math.min(normalBounds.height, a.height) } : normalBounds);
    normalBounds = null;
  }
  win.setAlwaysOnTop(on);
  win.setSkipTaskbar(on && !IS_MAC);
  if (on) win.setVisibleOnAllWorkspaces(true);
  else win.setVisibleOnAllWorkspaces(false);
}

function reloadSettings() {
  const next = settingsFile.load(SETTINGS_FILE);
  if (same(next, settings)) return;
  const usageChanged = next.values["usage-period"] !== settings.values["usage-period"];
  const keysChanged = ["shortcuts", "global-shortcut", "workspace-keys", "tab-keys"].some((k) => next.values[k] !== settings.values[k]);
  const styleChanged = ["window-style", "dropdown-height"].some((k) => next.values[k] !== settings.values[k]);
  settings = next;
  if (keysChanged) applyKeys();
  if (styleChanged) applyWindowStyle();
  forceSlow = true;
  setPhone();
  send("settings:changed", settingsState());
  if (usageChanged) sendUsage();
}

function startSettings(saved) {
  try {
    // themes chosen before there was a settings file
    const t = saved?.theme || {};
    settingsFile.ensure(SETTINGS_FILE, {
      ...fromAppearance(t.appearance, typeof t.dark === "string" ? t.dark : undefined, typeof t.light === "string" ? t.light : undefined),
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
/** Keep something without a file of its own in one, so that it can be typed as a path. */
function saveDrop(name, bytes) {
  const dir = path.join(RUNTIME_DIR, "dropped");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = path.basename(String(name || "file")).replace(/[^\w.-]/g, "_").replace(/^\.+/, "").slice(-80) || "file";
  const file = path.join(fs.mkdtempSync(path.join(dir, "d-")), safe);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  return file;
}

/** The sound-file setting's sound as a data: URL, or null. */
let soundRead = null; // {file, stamp, url}
function ownSound() {
  const file = settings.values["sound-file"]?.replace(/^~(?=\/)/, HOME);
  if (!file) return null;
  try {
    const st = fs.statSync(file);
    if (soundRead?.file === file && soundRead.stamp === st.mtimeMs) return soundRead.url;
    if (st.size > 5 << 20) throw new Error("over 5 MB");
    const type = { ".mp3": "mpeg", ".oga": "ogg", ".ogg": "ogg", ".wav": "wav", ".m4a": "mp4", ".flac": "flac", ".opus": "ogg" }[path.extname(file).toLowerCase()];
    if (!type) throw new Error("not a sound file (.wav, .ogg, .mp3, .flac, .m4a)");
    soundRead = { file, stamp: st.mtimeMs, url: `data:audio/${type};base64,${fs.readFileSync(file).toString("base64")}` };
    return soundRead.url;
  } catch (e) {
    console.error(`maeve: sound-file: ${e.message}`);
    return null;
  }
}

function wireIpc() {
  let started = false;
  ipcMain.handle("session:load", (e) => {
    if (started || e.sender !== win?.webContents) {
      // another window: what it was made with
      const data = wins.get(e.sender.id)?.data;
      return data?.groups ? session.withRestoreCommands(data, { agents: settings.values["resume-agents"] }) : null;
    }
    started = true;
    const data = settings.values["restore-session"] ? session.load(SESSION_FILE()) : null;
    // terminals still running that no saved workspace claims (a crash before the save)
    const lost = session.unclaimed(data, ptys.adopted());
    return data || lost.length ? session.withRestoreCommands(session.withRecovered(data, lost), { agents: settings.values["resume-agents"] }) : null;
  });
  ipcMain.on("sock:reply", (_e, n, result) => {
    asked.get(n)?.(result);
    asked.delete(n);
  });
  ipcMain.on("session:restored", (e) => {
    const entry = wins.get(e.sender.id);
    if (entry) entry.ready = true;
    for (const [host, h] of remotes.hosts) if (h.state) e.sender.send("remote:state", host, h.state);
    // what agents said meanwhile may be about a pane in any of them
    if (!missedRead && [...wins.values()].every((x) => x.ready)) {
      missedRead = true;
      readMissed();
    }
  });
  let missedRead = false;
  ipcMain.on("session:save", (e, data) => writeSession(e.sender.id, data));
  ipcMain.on("session:final", (e, data) => {
    writeSession(e.sender.id, data);
    const entry = wins.get(e.sender.id);
    if (!quitting) return entry && leave(entry);
    if (entry) entry.final = true;
    if ([...wins.values()].every((x) => x.final)) finishQuit();
  });
  // ---- workspaces on the move between windows: their terminals stay where they are, and
  // the window that gets them attaches, as after a restart
  ipcMain.handle("win:list", (e) => [...wins.values()].filter((x) => x.w.webContents !== e.sender && !x.leaving).map((x) => ({ id: x.w.webContents.id, title: x.w.getTitle() })));
  // not window.close(): that skips the "close" event, and with it the saving
  ipcMain.on("win:close", (e) => wins.get(e.sender.id)?.w.close());
  ipcMain.on("win:move", (e, to, groups) => {
    const dest = wins.get(to);
    if (dest) {
      tellWin(dest.w, "win:adopt", groups);
      return raise(dest.w);
    }
    const from = wins.get(e.sender.id);
    const b = from?.w.getNormalBounds();
    createWindow({ ...(from?.data || {}), windows: undefined, archived: undefined, selected: 0, window: b && { ...b, x: b.x + 40, y: b.y + 40 }, groups: groups || [] }, true);
  });
  // `maeve DIR` starts the app with --cwd=DIR: open a workspace there
  const openArg = process.argv.find((a) => a.startsWith("--cwd="));
  const openCwd = openArg ? openArg.slice(6) : null;
  ipcMain.handle("env", (e) => ({
    themes: themesIn(path.join(path.dirname(SETTINGS_FILE), "themes")),
    platform: process.platform, home: HOME, font: process.env.MAEVE_FONT || null, cwd: process.cwd(),
    welcome: !started && e.sender === win?.webContents && process.env.MAEVE_WELCOME !== "0",
    openCwd: !started && e.sender === win?.webContents && openCwd && fs.existsSync(openCwd) ? openCwd : null,
  }));
  ipcMain.on("pty:spawn", (e, opts) => {
    homes.set(opts.paneId, e.sender.id);
    spawnPane(opts);
  });
  const screens = new Screens(path.join(app.getPath("userData"), "screens"));
  ipcMain.on("screen:save", (_e, id, text) => settings.values["restore-text"] && screens.save(id, text));
  ipcMain.handle("screen:read", (_e, id) => (settings.values["restore-text"] ? screens.read(id) : ""));
  ipcMain.on("screen:forget", (_e, id) => screens.forget(id));
  ipcMain.on("screen:only", (e, ids) => {
    if (e.sender !== win?.webContents) return;
    const others = [...wins.values()].flatMap((x) => [...session.paneIds(x.data)]);
    screens.keepOnly(new Set(settings.values["restore-text"] ? [...ids, ...others] : []));
  });
  // end the agent in a terminal, not its shell
  ipcMain.handle("agent:end", async (_e, id, vendor) => {
    const pid = new Map(ptys.pids()).get(id);
    if (!pid) return false;
    const table = await procinfo.psTable();
    const hit = procinfo.descendants(pid, table).find((d) => procinfo.vendorOf(table.procs.get(d)?.args || "") === vendor);
    if (hit) process.kill(hit, "SIGTERM");
    return !!hit;
  });
  ipcMain.on("event", (_e, ev) => tellListeners(ev));
  ipcMain.on("pane:alt", (_e, on) => (fullScreenProgram = !!on));
  ipcMain.on("pty:write", (_e, id, data) => (remotes.has(id) ? remotes : ptys).write(id, data));
  ipcMain.on("pty:resize", (_e, id, cols, rows) => (remotes.has(id) ? remotes : ptys).resize(id, cols, rows));
  ipcMain.on("pty:hangup", (_e, id) => {
    if (remotes.has(id)) remotes.hangup(id);
    else if (!ptys.hangup(id)) sendTo(id, "pty:exit", id);
  });
  ipcMain.on("remote:retry", (_e, host) => remotes.retry(host));
  ipcMain.handle("remote:hosts", () => knownHosts());
  ipcMain.handle("remote:upload", async (_e, id, file) => {
    try {
      if (!remotes.has(id)) throw new Error("that terminal is gone");
      return { ok: await remotes.byPane.get(id).upload(file) };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.on("browser:trust", (_e, host, fingerprint) => browser.trust(String(host), String(fingerprint)));
  ipcMain.handle("browser:through", (_e, host) => {
    proxied.add(host);
    return browser.through(host, remotes.host(host).proxy);
  });
  // a picture on the clipboard, as a file; null when there is none
  ipcMain.handle("clipboard:image", () => {
    const img = clipboard.readImage();
    return img.isEmpty() ? null : saveDrop("clipboard.png", img.toPNG());
  });
  ipcMain.handle("menu:popup", (e, items) => new Promise((resolve) => {
    let chosen = null;
    const toTemplate = (list) => list.map((it) => (it === null ? { type: "separator" } : {
      label: it.label,
      enabled: it.enabled !== false,
      ...(it.submenu ? { submenu: toTemplate(it.submenu) } : { click: () => (chosen = it.id) }),
    }));
    Menu.buildFromTemplate(toTemplate(items)).popup({ window: BrowserWindow.fromWebContents(e.sender) || win, callback: () => setTimeout(() => { menuOpen = false; resolve(chosen); }, 0) });
    menuOpen = true;
  }));
  ipcMain.handle("browser:drive", async (_e, id, op, args, timeout) => {
    try {
      return { ok: await browser.drive(id, op, args, timeout || 30) };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.on("notify", (e, { title, body, paneId }) => {
    if (!settings.values["desktop-notifications"] || !Notification.isSupported()) return;
    const sound = settings.values["notification-sound"] && ownSound();
    const n = new Notification({ title, body, silent: !settings.values["notification-sound"] || !!sound });
    if (sound) e.sender.send("sound", sound);
    n.on("click", () => {
      // the pane may have moved to another window since
      const w = (wins.get(homes.get(paneId)) || wins.get(e.sender.id))?.w || win;
      raise(w);
      tellWin(w, "focus-pane", paneId);
    });
    n.show();
  });
  // the user's editor, from their own settings: it lives on without Maeve
  ipcMain.handle("editor:open", (_e, cmd) => new Promise((resolve) => {
    const p = spawn(resolveShell(), ["-lc", cmd], { cwd: HOME, detached: true, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    p.stderr.on("data", (d) => (said = (said + d).slice(-500)));
    p.on("error", (e) => resolve({ error: e.message }));
    p.on("exit", (code) => resolve(code ? { error: said.trim().split("\n").pop() || `it exited with ${code}` } : { ok: true }));
    setTimeout(() => resolve({ ok: true }), 3000); // one that stays open is fine
    p.unref();
  }));
  const tickets = new TicketWatch(path.join(app.getPath("userData"), "jira.json"), HOME);
  let looking = null; // one look at a time, for all windows
  const lookers = new Set();
  ipcMain.handle("tickets:look", (e, panes) => {
    const who = e.sender.id;
    if (!lookers.has(who)) {
      lookers.add(who);
      e.sender.once("destroyed", () => {
        lookers.delete(who);
        Promise.resolve(looking).then(() => tickets.forget(who)); // after a look that still runs
      });
    }
    const all = panes.map((p) => ({ ...p, codex: codexLogs.get(p.id) || null }));
    return (looking = Promise.resolve(looking).then(async () => ({ tickets: await tickets.look(all, settings.values["jira-url"], who), runs: tickets.runs })).catch(() => ({ tickets: {}, runs: {} })));
  });
  const history = new History(HOME);
  ipcMain.handle("history:search", (_e, q) => history.search(String(q)));
  ipcMain.on("badge", (e, own) => {
    const entry = wins.get(e.sender.id);
    if (entry) entry.unread = own;
    const count = [...wins.values()].reduce((n, x) => n + x.unread, 0);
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
  ipcMain.handle("drop:save", (_e, name, bytes) => saveDrop(name, bytes));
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
  ipcMain.on("agent:dir", (_e, id, dir) => agentDir(String(id), String(dir)));
  ipcMain.on("files:reveal", (_e, file) => {
    const f = path.resolve(String(file).replace(/^~(?=\/|$)/, HOME));
    if (fs.existsSync(f)) eshell.showItemInFolder(f);
  });
  ipcMain.on("settings:reveal", () => eshell.showItemInFolder(SETTINGS_FILE));
  ipcMain.on("theme:appearance", (_e, mode) => {
    if (["system", "light", "dark"].includes(mode) && nativeTheme.themeSource !== mode) nativeTheme.themeSource = mode;
  });
  const outcome = (fn) => async (_e, ...args) => {
    try {
      return { ok: await fn(...args) };
    } catch (e) {
      return { error: e.message };
    }
  };
  ipcMain.handle("land:look", async (_e, spots) => {
    // each computer's on its own; one that can't be reached doesn't keep the others
    const out = Array(spots.length).fill(null);
    await Promise.all([...new Set(spots.map((s) => s.host))].map(async (host) => {
      const at = spots.flatMap((s, i) => (s.host === host ? [i] : []));
      const got = await land.look(at.map((i) => String(spots[i].dir)), host ? remotes.host(host) : null).catch(() => []);
      at.forEach((i, n) => (out[i] = got[n] || null));
    }));
    return out;
  });
  ipcMain.handle("land:merge", outcome((dir, seen, host) => land.land(String(dir), { head: String(seen.head), baseHead: String(seen.baseHead) }, host ? remotes.host(host) : null)));
  ipcMain.handle("doctor", () => doctor.examine());
  ipcMain.handle("folder:choose", async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: "Your project", properties: ["openDirectory", "createDirectory"], defaultPath: HOME });
    return r.canceled ? null : r.filePaths[0];
  });
  // a project, from anywhere in it; worktrees need a commit
  ipcMain.handle("folder:look", (_e, dir) => new Promise((resolve) => {
    execFile("git", ["rev-parse", "--verify", "-q", "HEAD", "--show-toplevel"], { cwd: String(dir), timeout: 5000 }, (err, out) => {
      const top = err ? null : out.split("\n").find((l) => l.startsWith("/"));
      resolve({ dir: top && top !== HOME ? top : String(dir), repo: !!top && top !== HOME });
    });
  }));
  ipcMain.handle("phone", async (_e, what) => {
    if (what === "renew") phone.renew();
    await setPhone();
    return phone.status();
  });
  ipcMain.handle("opinion:vendors", () => opinions.vendors());
  ipcMain.handle("opinion:ask", outcome(async (id, { vendor, dir, host, about }) => {
    const there = host ? remotes.host(host) : null;
    // the whole branch with what isn't committed; without a branch, only the latter
    let r = await review.changes(String(dir), "branch", there).catch(() => null);
    if (!r?.text.trim()) r = await review.changes(String(dir), "commit", there);
    if (!r.text.trim()) throw new Error("there are no changes to review");
    return opinions.ask(String(id), { vendor, command: vendor === "own" ? settings.values["review-command"] : null, dir: host ? null : r.root, diff: r.text, about: String(about || "") });
  }));
  ipcMain.on("opinion:stop", (_e, id) => opinions.stop(String(id)));
  ipcMain.handle("git:changes", outcome((dir, since, host) => review.changes(String(dir), since, host ? remotes.host(host) : null)));
  ipcMain.handle("git:worktree", outcome((dir, branch, host) => review.worktree(String(dir), String(branch), host ? remotes.host(host) : null, settings.values["setup-worktrees"])));
  const allowed = new Allowed(path.join(app.getPath("userData"), "worktree-setup.json"));
  ipcMain.handle("ci:failures", outcome((url, sha) => ci.failures(String(url), String(sha))));
  ipcMain.handle("git:setup", outcome((dir, host) => review.setupOf(String(dir), allowed, host ? remotes.host(host) : null)));
  ipcMain.handle("git:allow-setup", outcome((key, offered, run) => allowed.set(String(key), { run: String(offered.run), script: offered.script == null ? null : String(offered.script) }, String(run))));
  ipcMain.handle("git:commit", outcome((dir, message, push, host, only) => review.commit(String(dir), String(message), !!push, host ? remotes.host(host) : null, Array.isArray(only) ? only.map(String) : null)));
  ipcMain.handle("git:history", outcome((dir, host) => review.history(String(dir), host ? remotes.host(host) : null)));
  ipcMain.handle("git:show", outcome((dir, hash, host) => review.shown(String(dir), String(hash), host ? remotes.host(host) : null)));
  ipcMain.handle("git:sync", outcome((dir, how, host) => review.sync(String(dir), how === "pull" ? "pull" : "push", host ? remotes.host(host) : null)));
  ipcMain.handle("git:discard", outcome((dir, file, host) => review.discard(String(dir), file, (f) => eshell.trashItem(f), host ? remotes.host(host) : null)));
  // the user's own status-command, for the bar at the foot of the window
  ipcMain.handle("status:run", (_e, cwd) => new Promise((resolve) => {
    const command = settings.values["status-command"];
    if (!command) return resolve("");
    execFile("sh", ["-c", command], { cwd: fs.existsSync(cwd) ? cwd : HOME, timeout: 4000, env: { ...process.env, PATH: process.env.PATH } }, (_e2, out) => resolve(String(out || "").split("\n")[0].slice(0, 300)));
  }));
  ipcMain.handle("git:remove-worktree", outcome((dir, host) => review.removeWorktree(String(dir), host ? remotes.host(host) : null)));
  ipcMain.handle("git:is-worktree", outcome((dir, host) => review.isWorktree(String(dir), host ? remotes.host(host) : null)));
  const FILE_OPS = { list: files.list, stamp: files.stamp, read: files.read, media: files.media, write: files.write, find: files.find, locate: files.locate };
  ipcMain.handle("files", outcome((op, ...args) => {
    if (!Object.hasOwn(FILE_OPS, op)) throw new Error("no such thing");
    const host = args.pop();
    return FILE_OPS[op](...args, host ? remotes.host(host) : null);
  }));
  ipcMain.handle("agent:resume", (_e, leaf) => (leaf.claude ? claude.restoreCommand(null, leaf.claude) : session.codexCommand(leaf.codex)));
  ipcMain.handle("tmux:sessions", async (_e, host) => {
    const argv = ["list-sessions", "-F", "#{session_name}\t#{session_windows}\t#{session_attached}"];
    const out = host ? await remotes.host(host).exec(["tmux", ...argv]).then((r) => (r.code ? "" : r.out), () => "")
      : await new Promise((resolve) => execFile("tmux", argv, { timeout: 3000, env: { ...process.env, TMUX: "" } }, (e, o) => resolve(e ? "" : o)));
    return out.split("\n").filter(Boolean).map((l) => l.split("\t")).map(([name, windows, attached]) => ({ name, windows: +windows, attached: +attached }));
  });
  ipcMain.handle("commands:custom", (_e, dir) => review.customCommands(path.join(path.dirname(SETTINGS_FILE), "commands"), dir));
  ipcMain.on("command:run", (_e, cmd) => runCommand(cmd));
  ipcMain.on("theme:bg", (e, color) => {
    if (!IS_MAC && /^#[0-9a-f]{6}$/i.test(color)) wins.get(e.sender.id)?.w.setBackgroundColor(color);
  });
}

// ---------------------------------------------------------------- lifecycle
if (RELAUNCHING) {
  // on the way out: the relaunched process does everything
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => raise());
  app.whenReady().then(async () => {
    installRuntime();
    wirePtys();
    serve(SOCK);
    wireIpc();
    const saved = session.load(SESSION_FILE());
    startSettings(saved);
    seeThrough = settings.values["background-opacity"] < 100;
    applyKeys();
    await ptys.start().catch((e) => console.error("maeve: terminals:", e.message));
    createWindow(saved);
    for (const w of (settings.values["restore-session"] && saved?.windows) || []) createWindow(w, true);
    setInterval(() => tick().catch((e) => console.error("maeve: tick:", e.message)), 1000);
    setInterval(sendUsage, 30_000);
    setPhone();
    setInterval(setPhone, 20_000); // a network that was not there yet, or another address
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
    opinions.stopAll();
    phone.stop();
    remotes.close();
    try {
      fs.unlinkSync(SOCK);
    } catch {
      /* gone */
    }
  });
}
