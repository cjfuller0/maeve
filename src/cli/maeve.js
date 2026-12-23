#!/usr/bin/env node
// The `maeve` command inside Maeve's terminals. Run by Maeve's own Electron binary in
// node mode (see bin/maeve in the runtime dir), so it needs no separate Node install.
"use strict";
const net = require("net");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const settings = require("../shared/settings");
const settingsFile = require("../shared/settings-file");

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
  maeve theme                           open the theme picker
  maeve theme list [--dark|--light]     list themes
  maeve theme set NAME                  use NAME (for the appearance on screen now)
  maeve theme set --dark NAME --light NAME
                                        set the themes for dark and light
  maeve theme appearance system|light|dark
  maeve config                          where the settings file is, and what you changed
  maeve config edit                     open it in $EDITOR
  maeve config list                     every setting and its value
  maeve config get KEY / set KEY VALUE / reset KEY
  maeve config path                     just the path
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
    // don't wait forever; and don't let the timer keep us alive, as Claude Code waits for
    // its hooks around every tool call
    const giveUp = setTimeout(() => {
      process.stdin.destroy();
      resolve(s);
    }, 3000);
    process.stdin.on("end", () => {
      clearTimeout(giveUp);
      resolve(s);
    });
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

/** Theme names, read from the app's theme files: [{name, dark}]. Packaged, the
 * renderer's files are inside app.asar, which Electron's node mode can read. */
function themeNames() {
  const dir = path.join(__dirname, "..", "renderer").replace(`app.asar.unpacked${path.sep}`, `app.asar${path.sep}`);
  const read = (f) => {
    try {
      return fs.readFileSync(path.join(dir, f), "utf8");
    } catch {
      return "";
    }
  };
  const lum = (h) => {
    const n = parseInt(h.replace("#", ""), 16);
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const out = [];
  for (const m of read("themes.js").matchAll(/name: "([^"]+)",[^\n]*\n(?:[^\n]*\n)*?\s*term: pal\("(#[0-9a-f]{6})"/g)) {
    out.push({ name: m[1], dark: lum(m[2]) < 0.25 });
  }
  for (const m of read("themes-ghostty.js").matchAll(/^ {2}("(?:[^"\\]|\\.)*"): "([0-9a-f]{6})/gm)) {
    const name = JSON.parse(m[1]);
    if (!out.some((t) => t.name.toLowerCase() === name.toLowerCase())) out.push({ name, dark: lum(m[2]) < 0.25 });
  }
  return out;
}

/** A theme's exact name, or an error that suggests near matches. */
function checkTheme(name, all) {
  if (!all.length) return name; // can't tell: the app checks it
  const key = String(name).toLowerCase();
  const hit = all.find((t) => t.name.toLowerCase() === key);
  if (hit) return hit.name;
  const near = all.filter((t) => t.name.toLowerCase().includes(key)).slice(0, 8).map((t) => t.name);
  throw new Error(`no theme called "${name}"${near.length ? `; did you mean: ${near.join(", ")}` : ""}`);
}

/** `maeve config`: works on the settings file itself, so Maeve needn't be running. */
async function config([sub, ...args]) {
  const file = settingsFile.settingsPath();
  const where = settingsFile.tilde(file);
  const keyArg = () => {
    const key = settings.normKey(args[0] || "");
    if (!key) throw new Error(`usage: maeve config ${sub} KEY${sub === "set" ? " VALUE" : ""}`);
    if (!settings.BY_KEY.has(key)) throw new Error(settings.check(key, "").error);
    return key;
  };
  const warn = (problems) => {
    for (const p of problems) console.error(`${where}${p.line ? `:${p.line}` : ""}: ${p.message}`);
  };
  switch (sub) {
    case undefined: {
      settingsFile.ensure(file);
      const { values, problems } = settingsFile.load(file);
      console.log(`Settings file: ${where}\n`);
      const changed = [...settings.BY_KEY.values()].filter((s) => !settings.same(values[s.key], s.default));
      if (changed.length) console.log(`Changed from the defaults:\n${changed.map((s) => `  ${s.key} = ${settings.format(values[s.key])}`).join("\n")}\n`);
      else console.log("Everything is at its default.\n");
      console.log("Edit it with: maeve config edit\nSee every setting: maeve config list");
      return warn(problems);
    }
    case "path":
      settingsFile.ensure(file);
      return console.log(file);
    case "list": {
      const { values, problems } = settingsFile.load(file);
      for (const s of settings.SETTINGS) {
        console.log(s.section ? `\n${s.section}` : `  ${`${s.key} = ${settings.format(values[s.key])}`.padEnd(38)} ${s.help}`);
      }
      return warn(problems);
    }
    case "get":
      return console.log(settings.format(settingsFile.load(file).values[keyArg()]));
    case "set": {
      const key = keyArg();
      if (args.length < 2) throw new Error("usage: maeve config set KEY VALUE");
      let value = args.slice(1).join(" ");
      if (settings.BY_KEY.get(key).type === "theme") value = checkTheme(value, themeNames());
      settingsFile.change(file, { [key]: value });
      return console.log(`${key} = ${settings.format(settingsFile.load(file).values[key])}  (saved in ${where})`);
    }
    case "reset": {
      const key = keyArg();
      const d = settings.BY_KEY.get(key).default;
      settingsFile.change(file, { [key]: d });
      return console.log(`${key} = ${settings.format(d)}  (the default)`);
    }
    case "edit": {
      settingsFile.ensure(file);
      const editor = process.env.VISUAL || process.env.EDITOR;
      const script = editor ? `${editor} "$1"` : 'if command -v nano >/dev/null 2>&1; then nano "$1"; else vi "$1"; fi';
      const code = await new Promise((resolve, reject) => {
        spawn("/bin/sh", ["-c", script, "sh", file], { stdio: "inherit" }).on("error", reject).on("close", resolve);
      });
      if (code) throw new Error(`the editor (${editor || "nano or vi"}) exited with ${code}; the file is ${where}`);
      return warn(settingsFile.load(file).problems);
    }
    default:
      throw new Error(`unknown config command "${sub}" (try: maeve config, or maeve help)`);
  }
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
    case "config":
    case "settings":
      return config(rest);
    case "theme":
    case "themes": {
      const [sub, ...args] = rest;
      if (!sub) return send([{ cmd: "theme", action: "open" }]);
      if (sub === "list") {
        const a = parse(args.filter((x) => x !== "--dark" && x !== "--light"), []);
        const want = args.includes("--dark") ? true : args.includes("--light") ? false : null;
        if (a._.length) throw new Error("usage: maeve theme list [--dark|--light]");
        const all = themeNames().filter((t) => want === null || t.dark === want);
        if (!all.length) throw new Error("could not read the theme list");
        console.log(all.map((t) => t.name).join("\n"));
        return;
      }
      if (sub === "set") {
        const a = parse(args, ["dark", "light"]);
        const all = themeNames();
        const msg = { cmd: "theme", action: "set" };
        if (a._.length) msg.name = checkTheme(a._.join(" "), all);
        if (a.dark) msg.dark = checkTheme(a.dark, all);
        if (a.light) msg.light = checkTheme(a.light, all);
        if (!msg.name && !msg.dark && !msg.light) throw new Error("usage: maeve theme set NAME | --dark NAME --light NAME");
        return send([msg]);
      }
      if (sub === "appearance") {
        if (!["system", "light", "dark"].includes(args[0])) throw new Error("usage: maeve theme appearance system|light|dark");
        return send([{ cmd: "theme", action: "set", appearance: args[0] }]);
      }
      throw new Error(`unknown theme command "${sub}"`);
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

module.exports = { claudeMessages, parse, defaultSocket, themeNames, checkTheme };
