// Stands in for tmux where a program only wants panes: Claude Code's agent teams run
// their teammates in tmux panes, and with this they are Maeve's splits. It is on PATH
// only inside `maeve teams`. Anything that names another tmux server goes to the real one.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const num = (id) => String(parseInt(id, 16));
const hex = (n) => BigInt(n).toString(16).padStart(12, "0");

/** tmux options: which take a value; the rest are flags, which can be joined (-dP). */
const VALUES = {
  "split-window": "tlceFp", "new-window": "tncFe", "new-session": "snctxyF", "send-keys": "tNc", "select-pane": "tTP", "display-message": "tcF",
  "list-panes": "tFf", "list-windows": "tFf", "list-sessions": "Ff", "list-clients": "tFf", "show-environment": "t", "kill-pane": "t", "select-layout": "t", "resize-pane": "txyLRUD", "set-option": "t",
  "show-options": "t", "break-pane": "tsnF", "join-pane": "tslp", "swap-pane": "ts", "capture-pane": "tSEb", "has-session": "t", "select-window": "t",
  "rename-window": "t", "kill-window": "t", "kill-session": "t", "respawn-pane": "tce",
};
const ALIAS = {
  splitw: "split-window", neww: "new-window", new: "new-session", send: "send-keys", selectp: "select-pane", display: "display-message", lsp: "list-panes",
  lsw: "list-windows", ls: "list-sessions", killp: "kill-pane", selectl: "select-layout", resizep: "resize-pane", set: "set-option", setw: "set-option",
  "set-window-option": "set-option", show: "show-options", breakp: "break-pane", joinp: "join-pane", movep: "join-pane", "move-pane": "join-pane", swapp: "swap-pane",
  capturep: "capture-pane", has: "has-session", selectw: "select-window", renamew: "rename-window", killw: "kill-window", respawnp: "respawn-pane",
};

function parse(argv) {
  const cmd = ALIAS[argv[0]] || argv[0];
  const takes = VALUES[cmd] ?? "t";
  const opts = {};
  const args = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { args.push(...argv.slice(i + 1)); break; }
    if (args.length || !/^-[A-Za-z]/.test(a)) { args.push(a); continue; }
    for (let j = 1; j < a.length; j++) {
      // resize-pane -L 5: the number is an argument of its own, and optional
      if (takes.includes(a[j])) {
        opts[a[j]] = j + 1 < a.length ? a.slice(j + 1) : argv[++i] ?? "";
        break;
      }
      opts[a[j]] = true;
    }
  }
  return { cmd, opts, args };
}

/** Fill in #{...}, with the few conditionals people use: #{?x,a,b} and #{==:a,b}. */
function format(text, vars) {
  const one = (s) => s.replace(/#\{([^{}]*)\}/g, (_, e) => {
    if (e.startsWith("?")) {
      const [c, a = "", b = ""] = e.slice(1).split(",");
      const v = vars[c] ?? c;
      return v && v !== "0" ? a : b;
    }
    if (e.startsWith("==:")) {
      const [a, b] = e.slice(3).split(",");
      return a === b ? "1" : "0";
    }
    return String(vars[e] ?? "");
  });
  let s = text.replace(/#([SIPWDT])/g, (_, c) => `#{${{ S: "session_name", I: "window_index", P: "pane_index", W: "window_name", D: "pane_id", T: "pane_title" }[c]}}`);
  for (let i = 0; i < 5 && /#\{[^{}]*\}/.test(s); i++) s = one(s);
  return s;
}

/** The variables of each pane. A workspace's tab is a tmux window. */
function describe(panes) {
  const windows = [...new Set(panes.map((p) => `${p.ws}.${p.tab}`))];
  const count = new Map();
  return panes.map((p) => {
    const w = `${p.ws}.${p.tab}`;
    const i = count.get(w) || 0;
    count.set(w, i + 1);
    return {
      id: p.pane, window: w, pane_id: `%${num(p.pane)}`, pane_index: i, pane_title: p.title, pane_width: p.cols, pane_height: p.rows, pane_active: p.focused ? 1 : 0,
      pane_current_command: (p.command || "sh").split(" ")[0], pane_current_path: p.cwd, pane_dead: 0, pane_in_mode: 0,
      window_id: `@${num(p.ws)}${p.tab}`, window_index: windows.indexOf(w), window_name: p.workspace, window_active: p.focused ? 1 : 0, window_width: p.cols, window_height: p.rows,
      session_name: "maeve", session_id: "$0", session_attached: 1, session_windows: windows.length, client_width: 200, client_height: 50, client_termname: "xterm-256color", client_termtype: "maeve", client_control_mode: 0, "allow-passthrough": "on", "focus-events": "on",
      pane_top: 0, pane_left: 0, status: "off", "status-position": "bottom", window_bigger: 0,
      window_panes: panes.filter((x) => `${x.ws}.${x.tab}` === w).length, version: "3.4", pid: process.ppid,
    };
  });
}

const share = (v) => (/^\d+%$/.test(v || "") ? parseInt(v, 10) / 100 : null);
const KEYS = { Enter: "enter", "C-m": "enter", KPEnter: "enter", Escape: "escape", Tab: "tab", BTab: "shift-tab", Space: "space", BSpace: "backspace", DC: "delete", Up: "up", Down: "down", Left: "left", Right: "right", Home: "home", End: "end", PPage: "page-up", PageUp: "page-up", NPage: "page-down", PageDown: "page-down" };

/** Run one command. ask: sends Maeve a message and gives its answer. Returns the output. */
async function run(argv, { ask, me }) {
  if (argv[0] === "-V") return "tmux 3.4";
  const { cmd, opts, args } = parse(argv);
  const all = async () => describe(await ask({ cmd: "list" }));
  /** The pane -t means: %1, @1, :0.1, a window's index, or the caller's. */
  const target = async (t = opts.t) => {
    if (/^%\d+$/.test(t || "")) return hex(t.slice(1));
    if (!t) return me;
    const panes = await all();
    const m = t.match(/^(?:[^:]*:)?(@\d+|\d+)?(?:\.(%?\d+))?$/);
    if (m?.[2]?.startsWith("%")) return hex(m[2].slice(1));
    const mine = panes.find((p) => p.id === me);
    const inside = panes.filter((p) => (m?.[1] ? (m[1][0] === "@" ? p.window_id === m[1] : p.window_index === +m[1]) : p.window === mine?.window));
    const hit = m?.[2] ? inside.find((p) => p.pane_index === +m[2]) : inside.find((p) => p.id === me) || inside[0];
    if (!hit) throw new Error(`can't find pane: ${t}`);
    return hit.id;
  };
  const show = async (id, fmt) => format(fmt, (await all()).find((p) => p.id === id) || {});
  // `cat` holds a pane's place until respawn-pane: the shell can do that
  const command = args.length && args.join(" ") !== "cat" ? args.join(" ") : null;
  switch (cmd) {
    case "split-window": {
      const from = await target();
      const { pane } = await ask({ cmd: "split", pane: from, down: !opts.h, cwd: opts.c, run: command && `exec ${command}` });
      const part = share(opts.l) || (opts.p ? opts.p / 100 : null);
      if (part) await ask({ cmd: "pane", op: "size", pane, [opts.h ? "width" : "height"]: part });
      if (!opts.d) await ask({ cmd: "focus", pane }).catch(() => {});
      return opts.P ? show(pane, opts.F || "#{session_name}:#{window_index}.#{pane_index}") : "";
    }
    case "new-window":
    case "new-session": {
      const { pane } = await ask({ cmd: "tab", pane: me, cwd: opts.c, run: command && `exec ${command}`, background: !!opts.d });
      if (opts.n) await ask({ cmd: "pane", op: "title", pane, name: opts.n });
      return opts.P ? show(pane, opts.F || "#{session_name}:#{window_index}") : "";
    }
    case "send-keys": {
      const pane = await target();
      if (opts.l) return void await ask({ cmd: "send", pane, raw: args.join("") });
      for (const a of args) {
        const key = KEYS[a] || a.match(/^[CM]-.$/)?.[0].toLowerCase();
        await ask(key ? { cmd: "send", pane, keys: [key] } : { cmd: "send", pane, raw: a });
      }
      return "";
    }
    case "select-pane": {
      const pane = await target();
      if (opts.T !== undefined) await ask({ cmd: "pane", op: "title", pane, name: opts.T });
      else if (opts.P === undefined) await ask({ cmd: "focus", pane });
      return "";
    }
    case "select-window": return void await ask({ cmd: "focus", pane: await target() });
    case "display-message": return opts.p ? show(await target(), args[0] || opts.F || "[#{session_name}] #{window_index}:#{window_name}") : "";
    case "list-panes": {
      const panes = await all();
      const at = opts.a || opts.s ? null : await target();
      const w = panes.find((p) => p.id === at)?.window;
      return panes.filter((p) => !w || p.window === w).map((p) => format(opts.F || "#{pane_index}: [#{pane_width}x#{pane_height}] #{pane_id}", p)).join("\n");
    }
    case "list-windows": {
      const seen = new Set();
      return (await all()).filter((p) => !seen.has(p.window) && seen.add(p.window)).map((p) => format(opts.F || "#{window_index}: #{window_name} (#{window_panes} panes)", p)).join("\n");
    }
    case "list-clients": return format(opts.F || "/dev/tty: #{session_name}", (await all()).find((p) => p.id === me) || {});
    case "show-environment": return "";
    case "list-sessions": return format(opts.F || "#{session_name}: #{session_windows} windows (attached)", (await all())[0] || {});
    case "has-session":
      if (opts.t && !/^=?(maeve|\$0)?(:|$)/.test(opts.t)) throw new Error(`can't find session: ${opts.t}`);
      return "";
    case "kill-pane":
    case "kill-window": return void await ask({ cmd: "close", pane: await target() });
    case "select-layout": return void await ask({ cmd: "layout", pane: await target(), how: args[0] || "tiled" });
    case "resize-pane": {
      const pane = await target();
      if (opts.Z) return void await ask({ cmd: "pane", op: "zoom", pane });
      return void await ask({ cmd: "pane", op: "size", pane, width: share(opts.x), height: share(opts.y) });
    }
    case "break-pane": return void await ask({ cmd: "pane", op: "move", pane: await target(opts.s) });
    case "join-pane": return void await ask({ cmd: "pane", op: "move", pane: await target(opts.s), to: await target(), down: !opts.h });
    case "respawn-pane": {
      const pane = await target();
      if (!command) return "";
      // from a file: these commands are long, and would fill the screen
      const file = path.join(process.env.MAEVE_TMUX_DIR || os.tmpdir(), `run-${process.pid}-${Date.now()}`);
      fs.writeFileSync(file, `rm -f "$0"\n${opts.c ? `cd '${opts.c.replace(/'/g, "'\\''")}' || exit\n` : ""}${command}\n`, { mode: 0o600, flag: "wx" });
      await ask({ cmd: "send", pane, raw: `${opts.k ? "\x15" : ""} exec sh '${file}'\r` });
      return "";
    }
    case "swap-pane": return void await ask({ cmd: "pane", op: "swap", pane: await target(opts.s), with: await target() });
    case "capture-pane": return opts.p ? (await ask({ cmd: "read", pane: await target(), all: opts.S === "-", lines: /^-\d+$/.test(opts.S || "") ? -opts.S : 0 })).text : "";
    case "rename-window": return void await ask({ cmd: "pane", op: "title", pane: await target(), name: args[0] });
    // looks that are Maeve's own business, and options nobody misses
    case "show-options": return /^focus-events$/.test(args[0] || "") ? (opts.v ? "on" : "focus-events on") : "";
    case "set-option": case "refresh-client": case "set-environment": case "bind-key": case "set-hook": return "";
    default: throw new Error(`unknown command: ${cmd}`);
  }
}

module.exports = { run, parse, format, num, hex };
