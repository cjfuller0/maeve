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
const ghostty = require("../shared/ghostty");

const USAGE = `usage:
  maeve notify [--title T] [BODY]       flag this pane
  maeve new [--name N] [--group G] [--cwd DIR] [CMD...]
                                        open a workspace, optionally running CMD
                                        (prints its pane; --background leaves you where you are)
  maeve split [right|down] [--pane PANE] [--cwd DIR] [--focus] [CMD...]
                                        split a pane, and print the new one
  maeve list [--json]                   every pane: its id, state, agent, workspace, directory
  maeve send PANE TEXT                  type TEXT there and press Enter (--no-enter: don't)
  maeve key PANE KEY...                 press keys: enter, escape, up, ctrl-c, ...
  maeve read PANE [--lines N|--all]     its screen, with N lines of scrollback or all of it
  maeve read PANE --last [--json]       what its last command printed (--json: and its exit code)
  maeve wait PANE [--timeout SECONDS]   until it is idle, or needs input (exit code 3)
  maeve wait PANE --for TEXT [--now] | --closed
                                        until TEXT appears (--now: or is there), or it closes
  maeve focus PANE / maeve close PANE
  maeve tab [--background] [CMD]        a tab in this workspace; prints its pane id
  maeve worktree BRANCH [CMD]           a workspace on a branch, in a git worktree of its own
  maeve attach [PANE]                   use a terminal from here, e.g. over ssh; Ctrl+] leaves it
  maeve teams [CLAUDE ARGS]             Claude Code agent teams, with teammates as splits
  maeve note [PANE] [TEXT | --set TEXT]  the workspace's notes: read, add a line, or replace them
  maeve workspace [PANE] [--name N] [--color C] [--about TEXT] [--group G] [--theme T] [--icon I] [--pin|--unpin] [--mute|--unmute]
  maeve open FILE[:LINE]                in the files pane, beside this terminal
  maeve layout save NAME | open NAME [--cwd DIR] | list
  maeve resume set COMMAND... | clear   what this terminal runs when it is back after a reboot
  maeve completion bash|zsh|fish        Tab completion for terminals outside Maeve
  maeve events                          what happens, as JSON lines (notifications, status, panes)
  maeve layout tiled|main-vertical|...  arrange this tab's panes
  maeve zoom [PANE] | swap PANE PANE | resize [PANE] left|right|up|down [PERCENT]
  maeve move PANE [--beside PANE] [--down]
  maeve toggle                          show Maeve, or hide it (for a desktop shortcut)
  maeve ssh [USER@]HOST [CMD]           a workspace on a server; what runs there survives a lost connection
  maeve browser open URL [--new] [--focus]
                                        a page beside this terminal (URL can be a port); then, in it:
  maeve browser snapshot                the page as text, with refs (e1, e2...) for click and fill
  maeve browser click REF | fill REF TEXT | press KEY...    (REF: or a CSS selector)
  maeve browser dblclick REF | hover REF | scroll up|down|top|bottom|REF
  maeve browser get text|html|value|attr|box|count REF [NAME] | is visible|enabled|checked REF
  maeve browser network [TEXT] | cookies [clear] | dialog [accept [TEXT] | dismiss]
  maeve browser goto URL | back | forward | reload | url | text | wait [TEXT]
  maeve browser size phone|tablet|laptop|WIDTHxHEIGHT|fit
  maeve browser eval JS | console | screenshot [FILE] [--full] | cdp METHOD [JSON]
                                        (maeve browser PANE ... for another pane's page)
  maeve rename NAME                     rename this workspace
  maeve set-status KEY VALUE [--icon I] [--color C] [--priority N]
  maeve clear-status KEY
  maeve set-progress 0.0-1.0 [--label L] / maeve clear-progress
  maeve log [--level info|progress|success|warning|error] [--source S] MESSAGE
  maeve clear-log
  maeve theme                           open the theme picker
  maeve theme list [--dark|--light]     list themes
  maeve theme set NAME                  use NAME, and stop matching the system
  maeve theme set --dark NAME --light NAME
                                        match the system, with these themes
  maeve theme match on|off              match the system's dark or light mode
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

/** Send one message and get its answer; an error there is an error here. */
function ask(msg) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection({ path: defaultSocket(), allowHalfOpen: true });
    let buf = "";
    c.setEncoding("utf8");
    c.on("error", reject);
    c.on("connect", () => c.end(`${JSON.stringify({ ...msg, reply: true })}\n`));
    c.on("data", (d) => (buf += d));
    c.on("end", () => {
      if (!buf) return reject(new Error("Maeve didn't answer: is it older than the maeve command?"));
      const r = JSON.parse(buf);
      if (r.error) reject(new Error(r.error));
      else resolve(r.ok);
    });
  });
}

/** Options, then a command: everything after the first word that isn't one is the command.
 * One word is taken as shell code; several are quoted as they came. */
function beforeCommand(args, names, flags) {
  const opts = {};
  let i = 0;
  for (; /^--./.test(args[i] || ""); i++) {
    const name = args[i].slice(2);
    if (flags.includes(name)) opts[name] = true;
    else if (names.includes(name) && i + 1 < args.length) opts[name] = args[++i];
    else throw new Error(`unknown option --${name}`);
  }
  if (args[i] === "--") i++;
  const words = args.slice(i);
  const quote = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);
  return { opts, run: (words.length === 1 ? words[0] : words.map(quote).join(" ")).trim() || null };
}

/** Maeve is closed but its terminals aren't: leave a hook's news for when it opens. */
function keepForLater(msgs, sock, e) {
  if (e.code !== "ENOENT" && e.code !== "ECONNREFUSED") return;
  try {
    const file = path.join(path.dirname(sock || defaultSocket()), "missed.jsonl");
    if (fs.existsSync(file) && fs.statSync(file).size > 1 << 20) return;
    const t = Date.now();
    fs.appendFileSync(file, `${JSON.stringify(msgs.map((m) => ({ ...m, missed: t })))}\n`, { mode: 0o600 });
  } catch {
    /* best effort */
  }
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
  for (const [name, s] of Object.entries(ghostty.themesIn(themesDir()))) {
    const i = out.findIndex((t) => t.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) out.splice(i, 1);
    out.push({ name, dark: lum(s.slice(0, 6)) < 0.25 });
  }
  return out;
}

/** The user's own themes, as Ghostty theme files. */
const themesDir = () => path.join(path.dirname(settingsFile.settingsPath()), "themes");

/** A bundled or own theme for a Ghostty config: {name, colours}, or null. */
function ghosttyTheme(name) {
  const hit = themeNames().find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (!hit) return null;
  const src = path.join(__dirname, "..", "renderer", "themes-ghostty.js").replace(`app.asar.unpacked${path.sep}`, `app.asar${path.sep}`);
  const m = fs.readFileSync(src, "utf8").split("\n").find((l) => l.startsWith(`  ${JSON.stringify(hit.name)}: "`));
  return { name: hit.name, colours: ghostty.themesIn(themesDir())[hit.name] || (m ? m.slice(m.indexOf('": "') + 4, -2) : "") };
}

/** A theme's exact name, or an error that suggests near matches. */
function checkTheme(name, all, kind) {
  if (!all.length) return name; // can't tell: the app checks it
  const key = String(name).toLowerCase();
  const hit = all.find((t) => t.name.toLowerCase() === key);
  if (hit) {
    const is = hit.dark ? "dark" : "light";
    if (kind && kind !== is) throw new Error(`${hit.name} is a ${is} theme; this needs a ${kind} one (see: maeve theme list --${kind})`);
    return hit.name;
  }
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
  if (sub === "keys") {
    const { COMMANDS, shortcuts } = require("../shared/keys");
    const now = shortcuts(process.platform === "darwin", settingsFile.load(file).values.shortcuts);
    return console.log(Object.keys(COMMANDS).map((c) => `${c.padEnd(22)} ${now[c] || "none"}`).join("\n"));
  }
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
      const { type, kind } = settings.BY_KEY.get(key);
      if (type === "theme") value = checkTheme(value, themeNames(), kind);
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
    case "import-ghostty": {
      const from = args[0] ? [args[0]] : ghostty.configFiles();
      if (!from.length) throw new Error("no Ghostty config found (give its path: maeve config import-ghostty FILE)");
      const r = ghostty.fromConfig(from.flatMap((f) => ghostty.readConfig(f)), ghosttyTheme);
      if (r.colours) {
        fs.mkdirSync(themesDir(), { recursive: true });
        const c = r.colours.split(" ");
        const keys = ["background", "foreground", "cursor-color", "cursor-text", "selection-background", "selection-foreground"];
        fs.writeFileSync(path.join(themesDir(), "My Ghostty"), [...keys.map((k, i) => c[i] && `${k} = #${c[i]}`), ...c.slice(6).map((x, i) => `palette = ${i}=#${x}`)].filter(Boolean).join("\n") + "\n");
      }
      const bad = Object.entries(r.settings).filter(([k, v]) => settings.check(k, v).error).map(([k]) => k);
      for (const k of bad) delete r.settings[k];
      if (r.missing.length) console.error(`no theme here is called ${r.missing.join(" or ")}`);
      if (!Object.keys(r.settings).length) return console.log("Nothing in it that Maeve has a setting for.");
      settingsFile.change(file, r.settings);
      for (const [k, v] of Object.entries(r.settings)) console.log(`${k} = ${settings.format(v)}`);
      if (r.colours) console.log("Your own colours are the theme \"My Ghostty\". Restart Maeve to see it.");
      return;
    }
    default:
      throw new Error(`unknown config command "${sub}" (try: maeve config, or maeve help)`);
  }
}

/** The start of an agent's last message, without the Markdown, for a notification. */
function firstWords(text, max = 280) {
  if (typeof text !== "string") return "";
  const s = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/^#+\s*|^\s*[-*]\s+/gm, "").replace(/\*\*|`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, "")}…` : s;
}

/** Map a Claude Code hook event to sidebar messages. */
function claudeMessages(ev, surface) {
  const name = ev.hook_event_name;
  const sid = ev.session_id;
  const sess = typeof sid === "string"
    ? [{ cmd: "claude-session", surface, session_id: sid, ended: name === "SessionEnd", reason: ev.reason, ...(typeof ev.cwd === "string" ? { cwd: ev.cwd } : {}) }]
    : [];
  const status = (value, color, icon) => ({
    cmd: "set-status", surface, key: "claude", value, color, icon, priority: 100, owner: "claude",
  });
  const note = (body, finished) => ({ cmd: "notify", surface, title: "Claude Code", body, ...(finished ? { finished } : {}) });
  switch (name) {
    case "UserPromptSubmit":
    case "PreToolUse":
    case "PostToolUse":
      return [status("Running", "green", "spinner"), ...sess];
    case "SessionStart":
      return [status("Ready", "blue"), ...sess];
    case "Stop":
      return [status("Ready", "blue"), note(firstWords(ev.last_assistant_message) || "Finished, ready for more", true), ...sess];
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
      if (msgs.length) await send(msgs, a.socket).catch((e) => keepForLater(msgs, a.socket, e));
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
      const { opts, run } = beforeCommand(rest, ["name", "group", "cwd"], ["background"]);
      const r = await ask({
        cmd, from: process.env.MAEVE_SURFACE || undefined, name: opts.name, group: opts.group, cwd: path.resolve(opts.cwd || process.cwd()), run,
        background: opts.background,
      });
      return console.log(r.pane);
    }
    case "split": {
      const dir = ["right", "down"].includes(rest[0]) ? rest.shift() : "right";
      const { opts, run } = beforeCommand(rest, ["pane", "cwd"], ["focus"]);
      if (!opts.pane) needSurface();
      const r = await ask({ cmd, pane: opts.pane || surface, down: dir === "down", cwd: opts.cwd && path.resolve(opts.cwd), run, focus: opts.focus });
      return console.log(r.pane);
    }
    case "list": {
      const panes = await ask({ cmd });
      if (rest.includes("--json")) return console.log(JSON.stringify(panes, null, 2));
      const rows = panes.map((p) => [p.focused ? "*" : p.pane === surface ? "." : " ", p.pane, p.state, p.agent || p.command || "-", p.workspace, p.cwd.replace(os.homedir(), "~")]);
      const wide = rows[0].map((_, i) => Math.min(30, Math.max(...rows.map((r) => r[i].length))));
      return console.log(rows.map((r) => r.map((x, i) => (i === r.length - 1 ? x : x.slice(0, 30).padEnd(wide[i]))).join("  ")).join("\n"));
    }
    case "send": {
      const [pane, ...words] = rest;
      const enter = words[0] !== "--no-enter";
      if (!enter) words.shift();
      if (words[0] === "--") words.shift();
      const text = words.length ? words.join(" ") : (await readStdin()).replace(/\n+$/, "");
      if (!pane || !text) throw new Error("usage: maeve send PANE [--no-enter] TEXT   (or TEXT on stdin)");
      await ask({ cmd, pane, text, enter });
      return;
    }
    case "key": {
      const [pane, ...keys] = rest;
      if (!keys.length) throw new Error("usage: maeve key PANE KEY...   (enter, escape, up, ctrl-c, ...)");
      await ask({ cmd: "send", pane, keys });
      return;
    }
    case "read": {
      const a = parse(rest.filter((x) => x !== "--all" && x !== "--last" && x !== "--json"), ["lines"]);
      const r = await ask({ cmd, pane: a._[0], all: rest.includes("--all"), last: rest.includes("--last"), lines: parseInt(a.lines, 10) || 0 });
      if (r.last && rest.includes("--json")) return console.log(JSON.stringify({ ...r.last, output: r.text }, null, 2));
      return console.log(r.text);
    }
    case "wait": {
      const flags = ["--closed", "--now"];
      const a = parse(rest.filter((x) => !flags.includes(x)), ["for", "timeout"]);
      const { state } = await ask({ cmd, pane: a._[0], text: a.for, timeout: parseFloat(a.timeout) || 600, closed: rest.includes("--closed"), now: rest.includes("--now") });
      console.log(state);
      process.exitCode = { timeout: 1, "needs-input": 3, closed: a.for ? 4 : 0 }[state] || 0;
      return;
    }
    case "attach": {
      const { keepers, attach } = require("./attach");
      const ks = await keepers(path.join(path.dirname(defaultSocket()), "terminals"));
      try {
        const there = new Map(ks.flatMap((k) => k.panes.map((p) => [p.id, { k, ...p }])));
        // Maeve knows more about them, when it is running
        const known = await ask({ cmd: "list" }).catch(() => []);
        const rows = [...there.values()].map((p) => {
          const x = known.find((y) => y.pane === p.id);
          return { id: p.id, k: p.k, label: x ? [x.workspace, x.agent || x.command || "-", x.state] : [p.title || path.basename(p.cwd || ""), "-", ""], cwd: (x?.cwd || p.cwd || "").replace(os.homedir(), "~") };
        }).filter((r) => r.id !== surface);
        if (!rows.length) throw new Error("no terminals are running");
        let hit;
        if (rest[0]) {
          const hits = rows.filter((r) => r.id.startsWith(rest[0]) || r.label[0].toLowerCase() === rest[0].toLowerCase());
          if (hits.length !== 1) throw new Error(hits.length ? `several terminals match "${rest[0]}": use an id` : `no terminal "${rest[0]}" (see: maeve attach)`);
          [hit] = hits;
        } else {
          rows.forEach((r, i) => console.log(`${String(i + 1).padStart(3)}  ${r.id.slice(0, 6)}  ${r.label[0].slice(0, 28).padEnd(28)}  ${r.label[1].slice(0, 16).padEnd(16)}  ${r.label[2].padEnd(11)}  ${r.cwd}`));
          if (!process.stdin.isTTY) return;
          const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
          const n = await new Promise((r) => rl.question("Which one? (Ctrl+] leaves it again) ", r));
          rl.close();
          hit = rows[n - 1];
          if (!hit) return;
        }
        if (!process.stdin.isTTY) throw new Error("maeve attach needs a terminal");
        if (process.env.MAEVE_SURFACE === hit.id) throw new Error("that is this terminal");
        ks.forEach((k) => k !== hit.k && k.c.destroy());
        console.log(`[${await attach(hit.k, hit.id)}]`);
      } finally {
        ks.forEach((k) => k.c.destroy()); // or they keep this from ending
      }
      return;
    }
    case "teams": {
      // Claude Code's agent teams, with teammates as splits
      needSurface();
      const { num } = require("./tmux");
      const dir = fs.mkdtempSync(path.join(path.dirname(defaultSocket()), "teams-"));
      const q = (x) => `'${x.replace(/'/g, `'\\''`)}'`;
      fs.writeFileSync(path.join(dir, "tmux"), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 MAEVE_TMUX_DIR=${q(dir)} exec ${q(process.execPath)} ${q(__filename)} tmux "$@"\n`, { mode: 0o755 });
      const env = { ...process.env, CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1", TMUX: `${defaultSocket()},${process.pid},0`, TMUX_PANE: `%${num(surface)}`, PATH: `${dir}:${process.env.PATH}` };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = require("child_process").spawn("claude", ["--teammate-mode", "tmux", ...rest], { stdio: "inherit", env });
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
      process.exitCode = await new Promise((r) => {
        child.on("error", () => { console.error("maeve: claude is not installed"); r(127); });
        child.on("exit", (code, sig) => r(sig ? 1 : code));
      });
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    }
    case "tmux": {
      if (process.env.MAEVE_TMUX_LOG) fs.appendFileSync(process.env.MAEVE_TMUX_LOG, `${JSON.stringify(rest)}\n`);
      // -L and -S name another server: that is for the real tmux. Unless it is this one
      if (rest[0] === "-S" && rest[1] === defaultSocket()) rest.splice(0, 2);
      if (/^-[LSf]/.test(rest[0] || "")) {
        const PATH = process.env.PATH.split(":").filter((d) => d !== process.env.MAEVE_TMUX_DIR).join(":");
        const r = require("child_process").spawnSync("tmux", rest, { stdio: "inherit", env: { ...process.env, PATH, TMUX: "" } });
        process.exitCode = r.status ?? 127;
        return;
      }
      const out = await require("./tmux").run(rest, { ask, me: /^%\d+$/.test(process.env.TMUX_PANE || "") ? require("./tmux").hex(process.env.TMUX_PANE.slice(1)) : surface });
      if (out) console.log(out);
      return;
    }
    case "workspace": {
      // maeve workspace [PANE] [--name N] [--color C] [--about TEXT] [--pin | --unpin] [--group G]
      const own = rest[0] && !rest[0].startsWith("--") ? rest.shift() : surface;
      const { opts, run } = beforeCommand(rest, ["name", "color", "colour", "about", "group", "theme", "icon"], ["pin", "unpin", "mute", "unmute"]);
      if (run || !Object.keys(opts).length) throw new Error("usage: maeve workspace [PANE] [--name NAME] [--color COLOUR|auto] [--about TEXT] [--group GROUP] [--theme NAME|auto] [--icon EMOJI] [--pin | --unpin] [--mute | --unmute]");
      if (!own) needSurface();
      await ask({ cmd, pane: own, name: opts.name, color: opts.color ?? opts.colour, about: opts.about, group: opts.group, theme: opts.theme, icon: opts.icon, pinned: opts.pin ? true : opts.unpin ? false : undefined, muted: opts.mute ? true : opts.unmute ? false : undefined });
      return;
    }
    case "open": {
      // maeve open FILE[:LINE]: in the files pane beside this terminal
      needSurface();
      const m = (rest[0] || "").match(/^(.+?)(?::(\d+))?(?::\d+)?$/);
      if (!m) throw new Error("usage: maeve open FILE[:LINE]");
      const file = path.resolve(m[1]);
      await ask({ cmd, pane: surface, file, line: +m[2] || 0, dir: fs.existsSync(file) && fs.statSync(file).isDirectory() });
      return;
    }
    case "completion": {
      const text = require("./completion").script(rest[0]);
      if (!text) throw new Error("usage: maeve completion bash | zsh | fish   (Maeve's own terminals have it already)");
      return process.stdout.write(text);
    }
    case "resume": {
      // what this terminal starts when it is back after a restart of the computer
      needSurface();
      const { run } = beforeCommand(rest.slice(1), [], []);
      if (!["set", "clear"].includes(rest[0]) || (rest[0] === "set") !== !!run) throw new Error("usage: maeve resume set COMMAND... | clear");
      await ask({ cmd, pane: surface, run });
      return;
    }
    case "events": {
      // one JSON object a line, until Maeve quits
      const c = net.createConnection({ path: defaultSocket(), allowHalfOpen: true });
      c.on("connect", () => c.end('{"cmd":"events"}\n'));
      c.pipe(process.stdout);
      process.stdout.on("error", () => process.exit(0)); // head, say, has had enough
      return new Promise((resolve, reject) => { c.on("error", reject); c.on("close", resolve); });
    }
    case "layout": {
      if (["save", "open", "list"].includes(rest[0])) {
        const op = rest.shift();
        const { opts, run } = beforeCommand(op === "list" ? rest : [...rest.slice(1)], ["cwd"], ["background"]);
        if (run || (op !== "list" && !rest[0])) throw new Error("usage: maeve layout save NAME | open NAME [--cwd DIR] [--background] | list");
        if (op === "save") needSurface();
        const r = await ask({ cmd: "layouts", op, name: rest[0], pane: surface, cwd: path.resolve(opts.cwd || process.cwd()), background: opts.background });
        return console.log(op === "list" ? r.map((l) => `${l.name.padEnd(24)} ${l.from}`).join("\n") || "No saved layouts" : op === "save" ? r.file : r.pane || "");
      }
      needSurface();
      if (!rest[0]) throw new Error("usage: maeve layout tiled | even-horizontal | even-vertical | main-horizontal | main-vertical");
      await ask({ cmd, pane: surface, how: rest[0] });
      return;
    }
    case "zoom":
    case "swap":
    case "move":
    case "resize": {
      // maeve zoom [PANE] | swap PANE PANE | move PANE [--beside PANE] [--down] | resize [PANE] left|right|up|down [PERCENT]
      const m = { cmd: "pane", op: cmd };
      const words = rest.filter((x) => !x.startsWith("--"));
      if (cmd === "resize") {
        if (/^\d+$/.test(words[words.length - 1] || "") && words.length > 1) m.by = +words.pop();
        m.way = words.pop();
      }
      if (cmd === "move") {
        const { opts, run } = beforeCommand(rest.slice(1), ["beside"], ["down"]);
        if (run || !rest[0]) throw new Error("usage: maeve move PANE [--beside PANE] [--down]   (without --beside: to a tab of its own)");
        Object.assign(m, { to: opts.beside, down: opts.down });
        words.length = 1;
      }
      if (cmd === "swap" && words.length !== 2) throw new Error("usage: maeve swap PANE PANE");
      if (cmd === "swap") m.with = words[1];
      m.pane = words[0] || surface;
      if (!m.pane) needSurface();
      await ask(m);
      return;
    }
    case "toggle":
      return send([{ cmd }]);
    case "worktree": {
      // maeve worktree BRANCH [COMMAND]: a workspace on a branch in a folder of its own
      const [branch, ...more] = rest;
      if (!branch || branch.startsWith("-")) throw new Error("usage: maeve worktree BRANCH [--background] [COMMAND]");
      const { opts, run } = beforeCommand(more, ["cwd"], ["background"]);
      const r = await ask({ cmd, branch, run, cwd: path.resolve(opts.cwd || process.cwd()), from: surface || undefined, background: opts.background });
      console.error(r.path);
      return console.log(r.pane);
    }
    case "tab": {
      const { opts, run } = beforeCommand(rest, ["pane", "cwd"], ["background"]);
      if (!opts.pane) needSurface();
      const r = await ask({ cmd, pane: opts.pane || surface, cwd: opts.cwd && path.resolve(opts.cwd), run, background: opts.background });
      return console.log(r.pane);
    }
    case "askpass": {
      const r = await ask({ cmd, prompt: rest[0] });
      if (r.text === null) process.exitCode = 1;
      else console.log(r.text);
      return;
    }
    case "ssh": {
      // maeve ssh HOST [--name N] [--background] [COMMAND]
      const [host, ...more] = rest;
      if (!host || host.startsWith("-")) throw new Error("usage: maeve ssh [USER@]HOST [COMMAND]");
      const { opts, run } = beforeCommand(more, ["name", "group", "cwd"], ["background"]);
      return console.log((await ask({ cmd: "new", ssh: host, ...opts, run })).pane);
    }
    case "browser": {
      // maeve browser [PANE] OP ARGS: without a pane, the page beside this terminal
      const flags = { "--new": "fresh", "--focus": "focus" };
      const m = { cmd, pane: surface };
      const words = [];
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--") { words.push(...rest.slice(i + 1)); break; }
        if (words.length < 2 && flags[rest[i]]) m[flags[rest[i]]] = true;
        else if (words.length < 3 && rest[i] === "--timeout") m.timeout = parseFloat(rest[++i]);
        else words.push(rest[i]);
      }
      if (/^[0-9a-f]{4,12}$/.test(words[0] || "") && words.length > 1) m.pane = words.shift();
      const [op, ...args] = words;
      if (!op) throw new Error("usage: maeve browser open URL (then: snapshot, click, fill, ...; see maeve help)");
      if (!m.pane) needSurface();
      if (op === "eval" && !args.length) args.push(await readStdin());
      if (op === "screenshot") {
        const full = args.indexOf("--full");
        if (full >= 0) args.splice(full, 1);
        args[0] = path.resolve(args[0] || `screenshot-${Date.now()}.png`);
        if (full >= 0) args[1] = "full";
      }
      const r = await ask({ ...m, op, args });
      if (r.pane || r.text) console.log(r.pane || r.text);
      return;
    }
    case "note": {
      const set = rest[0] === "--set" || rest[1] === "--set";
      const words = rest.filter((x) => x !== "--set");
      const pane = /^[0-9a-f]{12}$/.test(words[0] || "") ? words.shift() : surface;
      if (!pane) needSurface();
      const text = words.join(" ") === "-" ? (await readStdin()).replace(/\n$/, "") : words.join(" ");
      const r = await ask({ cmd, pane, ...(words.length || set ? { text, set } : {}) });
      if (r.text) console.log(r.text);
      return;
    }
    case "focus":
    case "close":
      await ask({ cmd, pane: rest[0] });
      return;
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
        if (a.dark) msg.dark = checkTheme(a.dark, all, "dark");
        if (a.light) msg.light = checkTheme(a.light, all, "light");
        if (msg.name ? msg.dark || msg.light : !msg.dark && !msg.light) throw new Error("usage: maeve theme set NAME | --dark NAME --light NAME");
        return send([msg]);
      }
      if (sub === "match") {
        if (!["on", "off"].includes(args[0])) throw new Error("usage: maeve theme match on|off");
        return send([{ cmd: "theme", action: "set", match: args[0] === "on" }]);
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

module.exports = { claudeMessages, firstWords, parse, defaultSocket, themeNames, checkTheme };
