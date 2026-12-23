// The app's side of src/daemon/ptyd.js: finds the running keeper (or starts one) and passes
// terminals' input and output along. After an update the old keeper stays for the terminals
// it has, and new ones go to a new keeper.
"use strict";
const { EventEmitter } = require("events");
const { spawn } = require("child_process");
const { createHash } = require("crypto");
const fs = require("fs");
const net = require("net");
const path = require("path");

const PROTOCOL = 1;
// Chromium's open files and sockets would all be inherited, and held for as long as the
// keeper lives (an app's debugging port, say). bash can close them first; sh often can't
// name a file descriptor above 9. exec keeps the process id.
const CLEAN = 'for f in /dev/fd/*; do n=${f##*/}; case $n in *[!0-9]*|0|1|2) ;; *) eval "exec $n>&-";; esac; done; exec "$@"';
const BASH = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"].find((f) => fs.existsSync(f));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Emits: data(id, text, replay: in place of what is shown), exit(id), started(id, {pid, resumed}), failed(id, message). */
class Ptys extends EventEmitter {
  /** dir: where the keepers' sockets are; execPath: something that runs node scripts. */
  constructor({ dir, execPath = process.execPath, script = path.join(__dirname, "..", "daemon", "ptyd.js") }) {
    super();
    Object.assign(this, { dir, execPath, script });
    // which keeper this Maeve would start. Not by the file's dates: inside app.asar those are made up
    this.version = createHash("sha256").update(require("../../package.json").version).update(fs.readFileSync(script)).digest("hex").slice(0, 16);
    this.keepers = new Set();
    this.home = null; // the keeper new terminals go to
    this.panes = new Map(); // id -> {keeper, pid, cwd, adopted}
  }

  /** Connect to the keepers already running, and pick up the terminals they have. */
  async start() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(this.dir).filter((x) => x.endsWith(".sock"))) {
      const file = path.join(this.dir, f);
      try {
        await this.connect(file);
      } catch (e) {
        // refused: it died without cleaning up. Anything else may still be alive.
        if (e.code === "ECONNREFUSED") fs.rmSync(file, { force: true });
        else console.error(`maeve: terminal keeper ${f}: ${e.message}`);
      }
    }
  }

  connect(file) {
    return new Promise((resolve, reject) => {
      const c = net.createConnection(file);
      const k = { c, file, pid: null, current: false };
      let buf = "";
      const timer = setTimeout(() => c.destroy(new Error("no answer")), 4000);
      c.setEncoding("utf8");
      c.on("connect", () => k.c.write('{"op":"hello"}\n'));
      c.on("error", (e) => { clearTimeout(timer); reject(e); });
      c.on("data", (d) => {
        const lines = (buf + d).split("\n");
        buf = lines.pop();
        for (const line of lines) {
          const m = JSON.parse(line);
          if (m.ev !== "hello") {
            this.onEvent(k, m);
            continue;
          }
          clearTimeout(timer);
          if (m.protocol !== PROTOCOL) return c.destroy(new Error(`speaks protocol ${m.protocol}`));
          k.pid = m.pid;
          k.current = m.version === this.version;
          this.keepers.add(k);
          if (k.current) this.home = k;
          for (const p of m.panes) this.panes.set(p.id, { keeper: k, pid: p.pid, cwd: p.cwd, adopted: true });
          resolve(k);
        }
      });
      c.on("close", () => {
        clearTimeout(timer);
        reject(new Error("closed"));
        this.keepers.delete(k);
        if (this.home === k) this.home = null;
        for (const [id, p] of [...this.panes]) {
          if (p.keeper !== k) continue;
          this.panes.delete(id);
          this.emit("exit", id);
        }
      });
    });
  }

  /** The keeper for new terminals, started if need be. */
  keeper() {
    if (this.home) return Promise.resolve(this.home);
    this.starting ||= this.launch().finally(() => (this.starting = null));
    return this.starting;
  }

  async launch() {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    const cmd = [this.execPath, this.script, this.dir, this.version];
    const [file0, ...args] = BASH ? [BASH, "-c", CLEAN, "maeve-terminals", ...cmd] : cmd;
    const child = spawn(file0, args, { detached: true, stdio: "ignore", cwd: "/", env });
    let failed = null;
    child.on("error", (e) => (failed = e.message));
    child.on("exit", (code) => (failed ||= `exited with ${code}`));
    child.unref();
    const file = path.join(this.dir, `${child.pid}.sock`);
    for (let i = 0; i < 200 && !failed; i++) {
      await sleep(25);
      if (!fs.existsSync(file)) continue;
      try {
        return await this.connect(file);
      } catch (e) {
        if (i > 190) failed = e.message;
      }
    }
    throw new Error(`the terminal keeper didn't start: ${failed || "timed out"}`);
  }

  onEvent(k, m) {
    const p = this.panes.get(m.id);
    if (m.ev === "data") this.emit("data", m.id, m.data, !!m.replay);
    else if (m.ev === "started") {
      if (p) p.pid = m.pid;
      this.emit("started", m.id, { pid: m.pid, resumed: !!m.resumed });
    } else if (m.ev === "guest") this.emit("guest", m.id, m.cols, m.rows);
    else if (m.ev === "exit") {
      this.panes.delete(m.id);
      this.emit("exit", m.id);
    } else if (m.ev === "failed") {
      this.panes.delete(m.id);
      this.emit("failed", m.id, m.message);
    } else if (m.ev === "error") console.error("maeve: terminal keeper:", m.message);
  }

  tell(k, m) {
    k.c.write(`${JSON.stringify(m)}\n`);
  }

  has(id) {
    return this.panes.has(id);
  }

  /** Terminals a keeper had when Maeve started that nobody has asked for yet. */
  adopted() {
    return [...this.panes].filter(([, p]) => p.adopted).map(([id, { cwd, pid }]) => ({ id, cwd, pid }));
  }

  /** Start a terminal; if a keeper already has it, pick it up where it is. */
  async open(spec) {
    const { id, cols, rows } = spec;
    const had = this.panes.get(id);
    if (had) {
      had.adopted = false;
      return this.tell(had.keeper, { op: "attach", id, cols, rows });
    }
    const p = { keeper: null, pid: null, cwd: spec.cwd, early: [] };
    this.panes.set(id, p);
    try {
      p.keeper = await this.keeper();
      this.tell(p.keeper, { op: "spawn", ...spec });
      for (const m of p.early) this.tell(p.keeper, m);
      p.early = null;
    } catch (e) {
      this.panes.delete(id);
      this.emit("failed", id, e.message);
    }
  }

  /** Something for one terminal; before its keeper is up, it waits. */
  pass(id, m) {
    const p = this.panes.get(id);
    if (!p) return false;
    if (p.keeper) this.tell(p.keeper, { ...m, id });
    else p.early.push({ ...m, id });
    return true;
  }

  write(id, data) {
    return this.pass(id, { op: "write", data });
  }

  resize(id, cols, rows) {
    return this.pass(id, { op: "resize", cols: Math.max(cols, 2), rows: Math.max(rows, 1) });
  }

  hangup(id) {
    return this.pass(id, { op: "hangup" });
  }

  /** [[id, pid]] of the terminals that are running. */
  pids() {
    return [...this.panes].filter(([, p]) => p.pid).map(([id, p]) => [id, p.pid]);
  }

  /** End every terminal, and the keepers with them. */
  stopAll() {
    for (const k of this.keepers) this.tell(k, { op: "stop" });
  }
}

module.exports = { Ptys };
