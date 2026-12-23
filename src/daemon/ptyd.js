// The terminals' keeper: a small background process that owns the PTYs, so that quitting,
// updating or crashing Maeve doesn't stop what runs in them. It keeps each terminal's
// screen in a headless xterm, and hands it over when Maeve comes back.
//
// Started by src/main/ptys.js as `ptyd.js DIR`; listens on DIR/<pid>.sock. Messages are
// JSON lines. From Maeve: {op, id, ...}; to Maeve: {ev, id, ...}. It leaves when it has no
// terminals and nobody is connected.
"use strict";
const fs = require("fs");
const net = require("net");
const path = require("path");
// everything is loaded now: after an update these files are gone or different
const pty = require("node-pty");
const { Terminal } = require("@xterm/headless");
const { SerializeAddon } = require("@xterm/addon-serialize");
const { Unicode11Addon } = loadUnicode();

function loadUnicode() {
  try {
    return require("@xterm/addon-unicode11");
  } catch {
    return {}; // only a matter of how wide some emoji are
  }
}

const PROTOCOL = 1;
const SCROLLBACK = 5000; // kept per terminal for handing over
const IDLE_MS = 3000;

const dir = process.argv[2];
const sock = path.join(dir, `${process.pid}.sock`);
const panes = new Map(); // id -> {id, proc, term, ser, cwd, attached, held, title}
const clients = new Set();

const identity = () => {
  try {
    const s = fs.statSync(__filename);
    return `${s.ino}:${s.mtimeMs}:${s.size}`;
  } catch {
    return null;
  }
};
const born = identity();

/** A guest (`maeve attach`) only hears about the terminal it is on. */
function tell(msg, only) {
  const line = `${JSON.stringify(msg)}\n`;
  for (const c of only ? [only] : clients) if (only || !c.guest || c.guest === msg.id) c.write(line);
}

function spawn({ id, file, args, cwd, env, cols, rows, run }, client) {
  if (panes.has(id)) return attach({ id, cols, rows }, client);
  let proc;
  try {
    proc = pty.spawn(file, args, { name: "xterm-256color", cols, rows, cwd, env });
  } catch (e) {
    tell({ ev: "failed", id, message: `could not start ${file}: ${e.message}` }, client);
    return;
  }
  const term = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
  const ser = new SerializeAddon();
  term.loadAddon(ser);
  if (Unicode11Addon) {
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
  }
  const p = { id, proc, term, ser, cwd, attached: true, held: null, title: "" };
  panes.set(id, p);
  term.onTitleChange((t) => (p.title = t));
  // programs ask the terminal things (its size, colours...): Maeve answers while it is
  // there; when it isn't, they still need an answer
  term.onData((d) => {
    if (!p.attached) proc.write(d);
  });
  // batch output: many small writes are the main cost with busy agents
  let pending = "";
  let timer = null;
  const flush = () => {
    timer = null;
    const d = pending;
    pending = "";
    if (!d) return;
    term.write(d);
    if (p.held) p.held.push(d);
    else if (p.attached) tell({ ev: "data", id, data: d });
  };
  p.flush = flush;
  proc.onData((d) => {
    pending += d;
    if (!timer) timer = setTimeout(flush, 4);
  });
  proc.onExit(({ exitCode }) => {
    clearTimeout(timer);
    flush();
    panes.delete(id);
    tell({ ev: "exit", id, code: exitCode });
    term.dispose();
    leaveIfIdle();
  });
  tell({ ev: "started", id, pid: proc.pid }, client);
  if (run) setTimeout(() => panes.has(id) && proc.write(`${run}\r`), 50);
}

/** Hand a terminal over: its screen, scrollback and modes, then whatever comes after. */
function attach({ id, cols, rows, guest }, client) {
  const p = panes.get(id);
  if (!p) return tell({ ev: "exit", id }, client);
  if (guest) client.guest = id;
  p.flush();
  if (p.held) return setTimeout(attach, 20, { id, cols, rows, guest }, client); // already on its way
  p.held = [];
  // the callback runs once everything so far is on the screen; later output waits in held
  p.term.write("", () => {
    fit(p, cols, rows, client);
    const title = p.title ? `\x1b]2;${p.title.replace(/[\x00-\x1f\x7f]/g, "")}\x07` : "";
    tell({ ev: "started", id, pid: p.proc.pid, resumed: true }, client);
    tell({ ev: "data", id, data: p.ser.serialize({ scrollback: SCROLLBACK }) + title + p.held.join("") }, client);
    if (p.held.length) for (const c of clients) if (c !== client && (!c.guest || c.guest === id)) tell({ ev: "data", id, data: p.held.join("") }, c);
    p.held = null;
    p.attached = true;
  });
}

/** A guest's window sets the size while it is there; Maeve's is back when it leaves. */
function fit(p, cols, rows, client) {
  if (!client.guest) p.own = [cols, rows];
  if (client.guest || ![...clients].some((c) => c.guest === p.id)) resize(p, cols, rows);
  if (client.guest) for (const c of clients) if (!c.guest) tell({ ev: "guest", id: p.id, cols, rows }, c);
}

function guestLeft(id) {
  const p = panes.get(id);
  if (!p || [...clients].some((c) => c.guest === id)) return;
  if (p.own) resize(p, ...p.own);
  for (const c of clients) if (!c.guest) tell({ ev: "guest", id, cols: 0, rows: 0 }, c);
}

function resize(p, cols, rows) {
  if (!(cols >= 2 && rows >= 1) || (cols === p.term.cols && rows === p.term.rows)) return;
  try {
    p.proc.resize(cols, rows);
    p.term.resize(cols, rows);
  } catch {
    /* exited */
  }
}

function hangup(p) {
  try {
    process.kill(p.proc.pid, "SIGHUP");
  } catch {
    /* gone: onExit says so */
  }
}

const OPS = {
  hello: (m, c) => tell({
    ev: "hello", protocol: PROTOCOL, pid: process.pid, current: born !== null && identity() === born,
    panes: [...panes.values()].map((p) => ({ id: p.id, pid: p.proc.pid, cwd: p.cwd, title: p.title })),
  }, c),
  spawn,
  attach,
  write: ({ id, data }) => panes.get(id)?.proc.write(data),
  resize: ({ id, cols, rows }, c) => panes.has(id) && fit(panes.get(id), cols, rows, c),
  hangup: ({ id }, c) => (panes.has(id) ? hangup(panes.get(id)) : tell({ ev: "exit", id }, c)),
  stop: () => {
    for (const p of panes.values()) hangup(p);
    setTimeout(() => leave(), 1500); // a shell that ignores the hangup goes with us
  },
};

const server = net.createServer((c) => {
  clients.add(c);
  let buf = "";
  c.setEncoding("utf8");
  c.on("data", (d) => {
    const lines = (buf + d).split("\n");
    buf = lines.pop();
    for (const line of lines) {
      try {
        const m = JSON.parse(line);
        if (Object.hasOwn(OPS, m.op)) OPS[m.op](m, c);
      } catch (e) {
        tell({ ev: "error", message: e.message }, c);
      }
    }
  });
  c.on("error", () => {});
  c.on("close", () => {
    clients.delete(c);
    if (c.guest) guestLeft(c.guest);
    if (!clients.size) for (const p of panes.values()) p.attached = false;
    leaveIfIdle();
  });
});

let idle = null;
function leaveIfIdle() {
  clearTimeout(idle);
  if (!panes.size && !clients.size) idle = setTimeout(() => !panes.size && !clients.size && leave(), IDLE_MS);
}

function leave() {
  try {
    fs.unlinkSync(sock);
  } catch {
    /* gone */
  }
  process.exit(0);
}

process.on("SIGHUP", () => {}); // Maeve's own terminal closing is not our business
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, leave);
process.umask(0o077);
server.listen(sock, leaveIfIdle);
