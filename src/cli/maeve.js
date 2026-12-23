#!/usr/bin/env node
// The `maeve` command inside Maeve's terminals. Run by Maeve's own Electron binary in
// node mode (see bin/maeve in the runtime dir), so it needs no separate Node install.
"use strict";
const net = require("net");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const USAGE = `usage:
  maeve notify [--title T] [BODY]       flag this pane
  maeve new [--name N] [--group G] [--cwd DIR] [CMD...]
                                        open a workspace, optionally running CMD
  maeve rename NAME                     rename this workspace
  maeve set-status KEY VALUE [--icon I] [--color C] [--priority N]
  maeve clear-status KEY
  maeve set-progress 0.0-1.0 [--label L] / maeve clear-progress
  maeve log [--level info|progress|success|warning|error] [--source S] MESSAGE
  maeve clear-log
  maeve claude-hook                     Claude Code hook (event JSON on stdin)
  maeve claude-statusline               Claude Code statusline (forwards plan limits)`;
const LOG_LEVELS = ["info", "progress", "success", "warning", "error"];

/** Where the app listens: the same rule as the main process uses. */
function defaultSocket() {
  if (process.env.MAEVE_SOCKET) return process.env.MAEVE_SOCKET;
  const dir = process.env.MAEVE_RUNTIME_DIR
    || (process.env.XDG_RUNTIME_DIR && process.platform !== "darwin" ? path.join(process.env.XDG_RUNTIME_DIR, "maeve")
      : path.join(os.tmpdir(), `maeve-${process.getuid()}`));
  return path.join(dir, "maeve.sock");
}

function send(msgs, sock) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock || defaultSocket());
    c.setTimeout(2000, () => c.destroy(new Error("timeout")));
    c.on("error", reject);
    c.on("connect", () => c.end(msgs.map((m) => JSON.stringify(m) + "\n").join(""), resolve));
  });
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let s = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (s += d));
    process.stdin.on("end", () => resolve(s));
    setTimeout(() => resolve(s), 3000);
  });
}

/** --flag value pairs (flags must be listed) and positionals; `--` ends options. */
function parse(argv, flags) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (m && flags.includes(m[1])) out[m[1]] = m[2] ?? argv[++i];
    else if (m) throw new Error(`unknown option --${m[1]}`);
    else out._.push(a);
  }
  return out;
}

/** Map a Claude Code hook event to sidebar messages. */
function claudeMessages(ev, surface) {
  const name = ev.hook_event_name;
  const sid = ev.session_id;
  const sess = typeof sid === "string"
    ? [{ cmd: "claude-session", surface, session_id: sid, ended: name === "SessionEnd", reason: ev.reason }]
    : [];
  const status = (value, color, icon) => ({
    cmd: "set-status", surface, key: "claude", value, color, icon, priority: 100, owner: "claude",
  });
  const note = (body) => ({ cmd: "notify", surface, title: "Claude Code", body });
  switch (name) {
    case "UserPromptSubmit":
    case "PreToolUse":
    case "PostToolUse":
      return [status("Running", "green", "spinner"), ...sess];
    case "SessionStart":
      return [status("Ready", "blue"), ...sess];
    case "Stop":
      return [status("Ready", "blue"), note("Finished, ready for more"), ...sess];
    case "Notification": {
      const msg = ev.message || "Needs your attention";
      if (ev.notification_type === "idle_prompt" || /waiting for your input/i.test(msg)) {
        return [status("Ready", "blue"), ...sess]; // idle reminder: Stop already notified
      }
      return [status("Needs input", "orange", "!"), note(msg), ...sess];
    }
    case "SessionEnd":
      return [{ cmd: "clear-status", surface, key: "claude" }, ...sess];
    default:
      return [];
  }
}

/** The user's own statusline command from ~/.claude/settings.json, if any. */
function userStatusLine() {
  for (const f of ["settings.local.json", "settings.json"]) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude", f), "utf8")).statusLine;
      if (s && s.command) return s.command;
    } catch {
      /* none */
    }
  }
  return null;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  let surface = process.env.MAEVE_SURFACE;
  const needSurface = () => {
    if (!surface) throw new Error("not running inside a Maeve terminal");
  };

  if (cmd === "claude-hook" || cmd === "claude-statusline") {
    // Must never break Claude Code: silent no-op outside Maeve or on error.
    const a = parse(rest, ["surface", "socket"]);
    surface = a.surface || surface;
    const input = await readStdin();
    let ev = {};
    try {
      ev = JSON.parse(input);
    } catch {
      /* empty */
    }
    if (cmd === "claude-hook") {
      const msgs = surface ? claudeMessages(ev, surface) : [];
      if (msgs.length) await send(msgs, a.socket).catch(() => {});
      return;
    }
    if (ev.rate_limits) {
      await send([{ cmd: "agent-limits", vendor: "claude", surface, rate_limits: ev.rate_limits }], a.socket).catch(() => {});
    }
    const own = userStatusLine();
    if (own) {
      const p = spawn("/bin/sh", ["-c", own], { stdio: ["pipe", "inherit", "inherit"] });
      p.stdin.end(input);
      await new Promise((r) => p.on("close", r));
    }
    return;
  }

  switch (cmd) {
    case "notify": {
      const a = parse(rest, ["title"]);
      needSurface();
      return send([{ cmd, surface, title: a.title || "", body: a._.join(" ") || "Needs attention" }]);
    }
    case "rename": {
      const a = parse(rest, []);
      needSurface();
      return send([{ cmd, surface, name: a._.join(" ") }]);
    }
    case "set-status": {
      const a = parse(rest, ["icon", "color", "priority"]);
      if (a._.length < 2) throw new Error("usage: maeve set-status KEY VALUE");
      needSurface();
      return send([{
        cmd, surface, key: a._[0], value: a._.slice(1).join(" "), icon: a.icon, color: a.color,
        priority: parseInt(a.priority || "0", 10) || 0,
      }]);
    }
    case "clear-status":
      needSurface();
      return send([{ cmd, surface, key: rest[0] }]);
    case "set-progress": {
      const a = parse(rest, ["label"]);
      const value = parseFloat(a._[0]);
      if (Number.isNaN(value)) throw new Error("usage: maeve set-progress 0.0-1.0 [--label L]");
      needSurface();
      return send([{ cmd, surface, value, label: a.label || "" }]);
    }
    case "clear-progress":
    case "clear-log":
      needSurface();
      return send([{ cmd, surface }]);
    case "log": {
      const a = parse(rest, ["level", "source"]);
      if (a.level && !LOG_LEVELS.includes(a.level)) throw new Error(`--level must be one of ${LOG_LEVELS.join(", ")}`);
      needSurface();
      return send([{ cmd, surface, level: a.level || "info", source: a.source || "", message: a._.join(" ") }]);
    }
    case "new": {
      // options come before the command; everything after the first word is the command
      const opts = [];
      let i = 0;
      while (i < rest.length && /^--(name|group|cwd)$/.test(rest[i])) opts.push(rest[i++], rest[i++]);
      if (rest[i] === "--") i++;
      const a = parse(opts, ["name", "group", "cwd"]);
      const words = rest.slice(i);
      const quote = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);
      const run = words.length === 1 ? words[0] : words.map(quote).join(" ");
      return send([{ cmd, from: process.env.MAEVE_SURFACE || undefined, name: a.name, group: a.group, cwd: path.resolve(a.cwd || process.cwd()), run: run.trim() }]);
    }
    default:
      console.error(USAGE);
      process.exitCode = cmd ? 2 : 0;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    const msg = e.code === "ENOENT" || e.code === "ECONNREFUSED" ? "Maeve is not running" : e.message;
    console.error(`maeve: ${msg}`);
    process.exitCode = 1;
  });
}

module.exports = { claudeMessages, parse, defaultSocket };
