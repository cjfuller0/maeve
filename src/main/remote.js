// Workspaces on other computers, over ssh. Per host there is one ssh process, which runs
// src/remote/keeper.py there. When it drops, the programs go on, and once it is back the
// terminals get what they missed. It also carries a SOCKS proxy, through which browser
// panes see the server's network: localhost is the server.
"use strict";
const { EventEmitter } = require("events");
const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { createHash } = require("crypto");

const SCRIPT = path.join(__dirname, "..", "remote", "keeper.py");
const SHIM = path.join(__dirname, "..", "remote", "maeve.py");
const { validSid } = require("../shared/claude-session");
const { wrapperScript, hookSettings } = require("./claude");
const { coreLoads, parseNvidia } = require("./system");
const LONGEST = 64 << 20; // a line from a server: 8 MB of a program's output, all of it escaped
const BOOT = "exec python3 -u -c 'import sys; r = sys.stdin.buffer; exec(compile(r.read(int(r.readline())), \"maeve\", \"exec\"))'";
const RETRY = [1, 2, 4, 8, 15, 30]; // seconds
const PIECE = 192 << 10;

/** What ssh may be given as a destination: never something it takes for an option. */
const validHost = (h) => typeof h === "string" && /^[^\s\-][^\s]*$/.test(h) && h.length < 300 && !/[\x00-\x1f'"`$;&|<>\\]/.test(h);

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

/** What brings a terminal's conversation back in a new shell. */
const resume = (x) => (x.claude ? `claude --resume ${x.claude}` : undefined);

/** One host. Emits what Ptys does, and: state({state, error, retryAt}), info({ps, panes}). */
class Host extends EventEmitter {
  constructor(name, { ssh = "ssh", env = {}, dir = os.tmpdir() } = {}) {
    super();
    Object.assign(this, { name, ssh, env });
    // git goes over this connection too, without signing in again (handoff.js)
    this.shared = path.join(dir, `ssh-${process.pid}-${createHash("sha256").update(name).digest("hex").slice(0, 8)}`);
    this.panes = new Map(); // id -> {spec, at, known, cols, rows}
    this.closing = new Set(); // closed here while the connection was down
    this.puts = new Map();
    this.execs = new Map();
    this.nputs = 0;
    this.tries = 0;
    this.busy = 0; // work that needs the connection without a terminal
    this.state = { state: "off" };
    this.proxy = null; // port of the SOCKS proxy, while connected
  }

  set(state, more = {}) {
    this.state = { state, ...more };
    this.emit("state", this.state);
  }

  get up() {
    return this.state.state === "connected";
  }

  async connect() {
    if (this.child || this.starting) return;
    this.starting = true;
    clearTimeout(this.timer);
    this.set("connecting");
    const port = await freePort().catch(() => null);
    this.starting = false;
    if (this.done) return;
    fs.rmSync(this.shared, { force: true });
    const child = spawn(this.ssh, [
      "-T", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3", "-o", "ConnectTimeout=15",
      // a connection of our own: someone else's shared one may close under us
      "-o", "ControlMaster=yes", "-o", `ControlPath=${this.shared}`, "-o", "ControlPersist=no", "-o", "RemoteCommand=none",
      ...(port ? ["-D", `127.0.0.1:${port}`] : []), "--", this.name, BOOT,
    ], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...this.env } });
    this.child = child;
    let parts = []; // of a line that hasn't ended yet
    let size = 0;
    let err = "";
    let bridged = false;
    child.stdin.on("error", () => {}); // it closed: "close" says so
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      size += d.length;
      if (!d.includes("\n")) {
        parts.push(d);
        if (size <= LONGEST) return;
        parts = [];
        size = 0;
        err = "It sent more than Maeve can take";
        return void child.kill();
      }
      const lines = (parts.join("") + d).split("\n");
      parts = [lines.pop()];
      size = parts[0].length;
      for (const line of lines) {
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue; // something the server's shell says when it starts
        }
        if (m?.ev === "bridge") {
          bridged = true;
          this.tell({ op: "hello" });
        } else if (m && bridged) {
          try {
            this.onEvent(m, port);
          } catch (e) { // a server's odd message must not end this program
            console.error(`maeve: ${this.name}: ${m.ev}:`, e);
          }
        }
      }
    });
    child.on("error", (e) => (err = e.message));
    child.on("close", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.proxy = null;
      for (const p of this.puts.values()) p.reject(new Error("the connection dropped"));
      this.puts.clear();
      for (const p of this.execs.values()) p.reject(new Error("the connection dropped"));
      this.execs.clear();
      this.cores = null;
      if (this.done) return;
      const why = err.trim().split("\n").filter((l) => !/^(Warning: Permanently added|debug)/.test(l)).slice(-2).join(" ");
      if (!bridged && (code === 127 || /python3: (command )?not found/i.test(err))) return this.set("failed", { error: `${this.name} needs Python 3 for this` });
      // asking again for a password that was refused or cancelled is no help
      if (!bridged && /permission denied|host key verification failed|too many authentication|bad configuration|traceback/i.test(err)) return this.set("failed", { error: why });
      const wait = RETRY[Math.min(this.tries++, RETRY.length - 1)] * 1000;
      this.set("waiting", { error: why || "The connection dropped", retryAt: Date.now() + wait });
      this.timer = setTimeout(() => this.connect(), wait);
    });
    child.stdout.on("error", () => {});
    const script = fs.readFileSync(SCRIPT);
    child.stdin.write(`${script.length}\n`);
    child.stdin.write(script);
  }

  tell(m) {
    this.child?.stdin.write(`${JSON.stringify(m)}\n`);
  }

  onEvent(m, port) {
    const p = this.panes.get(m.id);
    if (m.ev === "data") {
      if (!p) return;
      p.at = m.at;
      this.emit("data", m.id, m.data, !!m.replay);
    } else if (m.ev === "started") {
      if (p) p.known = true;
      this.emit("started", m.id, { pid: m.pid, resumed: !!m.resumed });
    } else if (m.ev === "exit") {
      this.tell({ op: "gone", id: m.id }); // it needn't be remembered there
      if (this.panes.delete(m.id)) this.emit("exit", m.id);
    } else if (m.ev === "info") this.emit("info", m);
    else if (m.ev === "said") {
      // only about a terminal of ours, and only what a server may say (see main.js)
      if (!p) return;
      if (m.event) p.claude = m.event.hook_event_name === "SessionEnd" ? null : m.event.maeve_transcript && validSid(m.event.session_id) ? m.event.session_id : p.claude;
      this.emit("said", m);
    } else if (m.ev === "sys") this.emit("sys", this.reading(m));
    else if (m.ev === "exec") {
      this.execs.get(m.n)?.resolve(m);
      this.execs.delete(m.n);
    }
    else if (m.ev === "put") {
      const put = this.puts.get(m.n);
      this.puts.delete(m.n);
      if (m.error) put?.reject(new Error(m.error));
      else put?.resolve(m.path);
    } else if (m.ev === "error") console.error(`maeve: ${this.name}:`, m.message);
    else if (m.ev === "hello") {
      this.tries = 0;
      this.proxy = port;
      this.home = m.home;
      this.tell({ op: "bin", files: this.programs(m.bin) });
      this.set("connected");
      for (const id of this.closing) this.tell({ op: "hangup", id });
      this.closing.clear();
      const there = new Set(m.panes);
      const ended = new Set(m.ended);
      for (const [id, x] of [...this.panes]) {
        if (there.has(id)) this.tell({ op: "attach", id, cols: x.cols, rows: x.rows, from: x.at });
        else if (ended.has(id) && x.known) {
          this.tell({ op: "gone", id });
          this.panes.delete(id);
          this.emit("exit", id);
        } else {
          if (x.known) this.emit("data", id, "\r\n\x1b[2m[the server restarted; this is a new shell]\x1b[0m\r\n");
          x.at = undefined;
          this.tell({ op: "spawn", ...x.spec, cols: x.cols, rows: x.rows, run: resume(x) || (x.known ? undefined : x.spec.run) });
        }
      }
    }
  }

  /** What goes on the terminals' PATH there. */
  programs(bin) {
    const { hooks } = hookSettings(path.posix.join(bin, "maeve"), "-");
    return { maeve: fs.readFileSync(SHIM, "utf8"), ...(process.env.MAEVE_CLAUDE_HOOKS === "0" ? {} : { claude: wrapperScript(), "claude-settings.json": JSON.stringify({ hooks }) }) };
  }

  /** Its counters as what the system monitor shows; null for what it can't tell. */
  reading(m) {
    const times = (m.cores || []).map(([busy, all]) => ({ times: { busy, idle: all - busy } }));
    const loads = this.cores ? coreLoads(this.cores, times) : times.map(() => 0);
    this.cores = times;
    const gpus = parseNvidia(m.gpus || "");
    return {
      cpu: { model: m.model || "CPU", real: m.real || null, cores: loads, load: loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : null, temp: m.temp ?? null },
      mem: m.total ? { used: m.total - m.free, total: m.total } : null, gpus: gpus.length ? gpus : null, models: [],
    };
  }

  /** Run a program there: {code, out, err}. */
  exec(argv, { cwd, limit = 30 } = {}) {
    if (!this.up) return Promise.reject(new Error(`not connected to ${this.name}`));
    const n = ++this.nputs;
    return new Promise((resolve, reject) => {
      this.execs.set(n, { resolve, reject });
      this.tell({ op: "exec", n, argv, cwd, limit });
    });
  }

  open(spec) {
    const { id, cols, rows } = spec;
    this.panes.set(id, { spec, cols: cols || 80, rows: rows || 24, at: undefined, known: false, claude: validSid(spec.claude) ? spec.claude : null });
    if (this.up) this.tell({ op: "spawn", ...spec, run: resume(this.panes.get(id)) || spec.run });
    else this.connect();
  }

  write(id, data) {
    if (this.up) this.tell({ op: "write", id, data });
  }

  resize(id, cols, rows) {
    Object.assign(this.panes.get(id), { cols: Math.max(cols, 2), rows: Math.max(rows, 1) });
    if (this.up) this.tell({ op: "resize", id, cols, rows });
  }

  hangup(id) {
    if (this.up) return this.tell({ op: "hangup", id });
    // the terminal goes now; the program there as soon as we can tell it
    this.closing.add(id);
    this.panes.delete(id);
    this.emit("exit", id);
  }

  /** Copy a local file there; resolves to its path on the server. */
  async upload(file) {
    if (!this.up) throw new Error(`not connected to ${this.name}`);
    const n = ++this.nputs;
    const h = await fs.promises.open(file);
    try {
      if (!(await h.stat()).isFile()) throw new Error("only files can be sent, not folders");
      const done = new Promise((resolve, reject) => this.puts.set(n, { resolve, reject }));
      done.catch(() => {});
      const piece = Buffer.alloc(PIECE);
      let { bytesRead } = await h.read(piece, 0, PIECE);
      for (;;) {
        const data = piece.toString("base64", 0, bytesRead);
        const next = await h.read(piece, 0, PIECE);
        if (!this.child || !this.puts.has(n)) break;
        const more = this.child.stdin.write(`${JSON.stringify({ op: "put", n, name: path.basename(file), data, last: !next.bytesRead })}\n`);
        if (!more) await new Promise((r) => { this.child.stdin.once("drain", r); this.child.once("close", r); });
        if (!next.bytesRead) break;
        bytesRead = next.bytesRead;
      }
      return await done;
    } finally {
      await h.close();
    }
  }

  close() {
    this.done = true;
    clearTimeout(this.timer);
    this.child?.stdin.end();
    this.child?.kill();
    fs.rmSync(this.shared, { force: true });
  }
}

/** All hosts; the same calls as Ptys, by terminal id. */
class Remotes extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.hosts = new Map();
    this.byPane = new Map(); // id -> Host
  }

  host(name) {
    if (!validHost(name)) throw new Error(`"${name}" is not a host for ssh`);
    let h = this.hosts.get(name);
    if (h) return h;
    h = new Host(name, this.opts());
    this.hosts.set(name, h);
    h.on("data", (...a) => this.emit("data", ...a));
    h.on("started", (...a) => this.emit("started", ...a));
    h.on("info", (m) => this.emit("info", m));
    h.on("said", (m) => this.emit("said", m));
    h.on("sys", (m) => this.emit("sys", name, m));
    h.on("state", (s) => {
      this.emit("state", name, s, h);
      if (s.state === "connected" && !h.panes.size) this.leave(h);
    });
    h.on("exit", (id) => {
      this.byPane.delete(id);
      this.emit("exit", id);
      if (!h.panes.size) this.leave(h);
    });
    return h;
  }

  /** The host, once connected. */
  async ready(name, seconds = 90) {
    const h = this.host(name);
    if (h.up) return h;
    h.connect();
    return new Promise((resolve, reject) => {
      const end = (fn, x) => {
        clearTimeout(timer);
        h.off("state", seen);
        fn(x);
      };
      const seen = (s) => {
        if (s.state === "connected") end(resolve, h);
        else if (s.state === "failed" || s.state === "waiting") end(reject, new Error(s.error || `can't connect to ${name}`));
      };
      const timer = setTimeout(() => end(reject, new Error(`no connection to ${name}`)), seconds * 1000);
      h.on("state", seen);
    });
  }

  /** Do something with the host, connected; it stays so until that is done. */
  async using(name, work) {
    const h = this.host(name);
    h.busy++;
    try {
      return await work(await this.ready(name));
    } finally {
      h.busy--;
      if (h.up && !h.panes.size) this.leave(h);
    }
  }

  /** Nothing of ours is open there any more: hang up, in a moment. */
  leave(h) {
    setTimeout(() => {
      if (h.panes.size || h.closing.size || h.busy || this.hosts.get(h.name) !== h) return;
      if (h.execs.size) return this.leave(h);
      h.close();
      this.hosts.delete(h.name);
    }, 30_000);
  }

  has(id) {
    return this.byPane.has(id);
  }

  open(name, spec) {
    const h = this.host(name);
    this.byPane.set(spec.id, h);
    h.open(spec);
  }

  write(id, data) { this.byPane.get(id).write(id, data); }
  resize(id, cols, rows) { this.byPane.get(id).resize(id, cols, rows); }
  hangup(id) { this.byPane.get(id).hangup(id); }

  retry(name) {
    for (const h of name ? [this.hosts.get(name)] : this.hosts.values()) {
      if (!h || h.child || !["waiting", "failed"].includes(h.state.state)) continue;
      if (!name && h.state.state === "failed") continue;
      h.connect();
    }
  }

  askInfo() {
    for (const h of this.hosts.values()) if (h.up && h.panes.size) h.tell({ op: "info" });
  }

  askSys(gpu) {
    for (const h of this.hosts.values()) if (h.up && h.panes.size) h.tell({ op: "sys", gpu });
  }

  stopAll() {
    for (const h of this.hosts.values()) for (const id of h.panes.keys()) if (h.up) h.tell({ op: "hangup", id });
  }

  close() {
    for (const h of this.hosts.values()) h.close();
  }
}

/** Names in ~/.ssh/config that stand for one host. */
function knownHosts(file = path.join(os.homedir(), ".ssh", "config")) {
  try {
    const names = fs.readFileSync(file, "utf8").split("\n").flatMap((l) => l.match(/^\s*Host(?:\s+|\s*=\s*)(.+)$/i)?.[1].trim().split(/\s+/) || []);
    return [...new Set(names)].filter((n) => !/[*?!]/.test(n) && validHost(n));
  } catch {
    return [];
  }
}

module.exports = { Remotes, Host, validHost, knownHosts };
