// Launches Maeve headless with its own state and runtime dirs, for end-to-end tests.
const { _electron } = require("playwright-core");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Terminals outlive Maeve by design; the tests' own must not outlive them.
const runDirs = [];
function stopTerminals() {
  for (const dir of runDirs) {
    try {
      for (const f of fs.readdirSync(path.join(dir, "terminals"))) process.kill(parseInt(f, 10), "SIGTERM");
    } catch {
      /* none left */
    }
  }
}

const ROOT = path.join(__dirname, "..", "..");

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("MAEVE_") || k.startsWith("ELECTRON_")) delete env[k];
  // a Maeve we might be running inside puts its wrapper dir on PATH
  env.PATH = env.PATH.split(":").filter((p) => !/maeve-bin|\/maeve\/bin$|maeve-\d+\/bin$/.test(p)).join(":");
  env.SHELL = "/bin/bash";
  return { ...env, ...extra };
}

// A test that fails leaves its Maeve running, and node waits for it forever (CI once
// sat for 6 hours): whatever is still open when a test file is done gets killed.
const running = new Set();
if (process.env.NODE_TEST_CONTEXT) {
  require("node:test").after(() => {
    for (const p of running) p.kill("SIGKILL");
    stopTerminals();
  });
}

async function launch(dirs, extra = {}) {
  const app = await _electron.launch({
    executablePath: require("electron"),
    args: [ROOT, "--ozone-platform=headless", "--disable-gpu"],
    cwd: dirs.work,
    env: cleanEnv({
      MAEVE_STATE_DIR: dirs.state, MAEVE_RUNTIME_DIR: dirs.run, MAEVE_NO_LEGACY: "1", HOME: dirs.home || os.homedir(), ...extra,
    }),
    timeout: 30_000,
  });
  const proc = app.process();
  running.add(proc);
  proc.once("exit", () => running.delete(proc));
  const win = await app.firstWindow();
  await win.waitForFunction(() => window.__maeve?.groups && window.__maeve.allWs().length > 0);
  return { app, win };
}

function tempDirs() {
  // macOS: its own temporary folder is behind a symlink, and too long for ssh's sockets
  const base = fs.mkdtempSync(path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "maeve-e2e-"));
  const d = { base, state: path.join(base, "state"), run: path.join(base, "run"), work: path.join(base, "work") };
  for (const k of ["state", "run", "work"]) fs.mkdirSync(d[k], { recursive: true });
  runDirs.push(d.run);
  return d;
}

/** Text currently on screen in a pane. */
const screenText = (win, i = 0) => win.evaluate((i) => {
  const a = window.__maeve;
  return a.cur.panes[i].snapshot(200, 200);
}, i);

async function waitForText(win, re, i = 0, ms = 10_000) {
  const end = Date.now() + ms;
  let t = "";
  while (Date.now() < end) {
    t = await screenText(win, i);
    if (re.test(t)) return t;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timed out waiting for ${re} in:\n${t}`);
}

const type = (win, text) => win.evaluate((t) => window.maeve.write(window.__maeve.cur.focused.id, t), text);

module.exports = { launch, tempDirs, screenText, waitForText, type };
