// Maeve's settings: the one list behind the settings window, the settings file and
// `maeve config`. The file is plain "key = value" lines with # comments. Changing a
// setting from the app edits only that line, so comments and order survive.

const { readShortcut, readShortcuts, readKeyList } = require("./keys");
const { readFolderColours, readStatusColours, readOneColour } = require("./colours");
const { readSite } = require("./tickets");
const { readHighlights } = require("./highlights");

const VENDOR_IDS = ["claude", "codex", "cursor", "gemini", "copilot", "other"];

// type: bool | number | choice | text | theme | list. A null default is written "auto".
// kind: only dark or light themes. when: only shown in the window while that is so.
const SETTINGS = [
  { section: "Appearance" },
  { key: "theme", type: "theme", default: "Maeve Dark", label: "Theme", help: "See them all with: maeve theme list", when: { "match-system": false } },
  { key: "match-system", type: "bool", default: false, label: "Match system", help: "Switch between a dark and a light theme when the system does" },
  { key: "dark-theme", type: "theme", kind: "dark", default: "Maeve Dark", label: "Dark theme", help: "With match-system, used while the system is dark", when: { "match-system": true } },
  { key: "light-theme", type: "theme", kind: "light", default: "Maeve Light", label: "Light theme", help: "With match-system, used while the system is light", when: { "match-system": true } },

  { key: "background-opacity", type: "number", default: 100, min: 20, max: 100, step: 5, whole: true, label: "Background opacity", help: "In percent: below 100 the desktop shows through. Leaving 100, or going back, needs a restart of Maeve" },

  { section: "Text" },
  { key: "font-family", type: "text", default: null, label: "Font", help: "An installed monospace font, e.g. JetBrains Mono" },
  { key: "font-size", type: "number", default: null, min: 6, max: 40, step: 1, label: "Font size", help: "In pixels, 6 to 40" },
  { key: "line-height", type: "number", default: 1.12, min: 1, max: 2, step: 0.02, label: "Line height", help: "1 is tight, 2 is double spaced" },
  { key: "cursor-style", type: "choice", options: ["block", "bar", "underline"], default: "block", label: "Cursor", help: "The cursor's shape; programs can change it" },
  { key: "cursor-blink", type: "bool", default: false, label: "Blinking cursor", help: "Blink the cursor in the focused pane" },

  { section: "Terminal" },
  { key: "shell", type: "text", default: null, label: "Shell", help: "Full path, e.g. /usr/bin/fish. For new terminals; auto is your login shell" },
  { key: "keep-running", type: "bool", default: true, label: "Keep running after quitting", help: "Programs carry on when Maeve quits or updates, and are back when it opens" },
  { key: "restore-session", type: "bool", default: true, label: "Bring back workspaces", help: "Off: Maeve opens with an empty one, besides what is still running" },
  { key: "resume-agents", type: "bool", default: true, label: "Resume agents", help: "Go on with their conversations after a restart. Off: a plain shell in the same folder" },
  { key: "confirm-close", type: "choice", options: ["always", "working", "never"], default: "always", label: "Warn before closing a workspace", help: "working: only while an agent there is in the middle of something" },
  { key: "restore-text", type: "bool", default: true, label: "Bring back text after a restart", help: "Keep what terminals showed in a file only you can read, for when the computer restarts" },
  { key: "sleep-agents-after", type: "number", default: null, min: 1, max: 10080, step: 5, whole: true, label: "Put idle agents to sleep", help: "After this many minutes unseen: Claude ends to free its memory, and goes on when you come back. auto: never" },
  { key: "scrollback", type: "number", default: 20000, min: 0, max: 1000000, step: 1000, whole: true, label: "Scrollback", help: "Lines kept per terminal" },
  { key: "copy-on-select", type: "bool", default: false, label: "Copy on select", help: "Selecting text copies it" },
  { key: "new-workspace-directory", type: "choice", options: ["current", "home"], default: "current", label: "New workspaces open in", help: "The current pane's directory, or your home directory" },

  { key: "new-workspace-folder", type: "text", default: null, label: "Or always in this folder", help: "For new workspaces, e.g. ~/code. A child still starts where its parent is" },
  { key: "keep-last-screen", type: "bool", default: false, label: "Keep a program's last screen", help: "When a full-screen program closes, leave what it showed in the scrollback" },
  { key: "link-click", type: "choice", options: ["click", "modifier"], default: "click", label: "Open links with", help: "A click, or a click while holding Ctrl (Cmd on a Mac)" },
  { key: "open-links-in", type: "choice", options: ["browser", "maeve"], default: "browser", label: "Open links in", help: "Your own browser, or a page beside the terminal. Shift+click opens the other one" },

  { key: "open-files-in", type: "text", default: null, label: "Open files in", help: "For paths clicked in a terminal: auto is the files pane, or an editor, e.g. code, nvim, or zed {file}:{line}" },

  { key: "highlights", type: "text", default: null, valid: readHighlights, label: "Highlight", help: "Words or /patterns/ in terminals, e.g. error: red, /took \\d+ms/: yellow" },
  { key: "inline-images", type: "bool", default: true, label: "Pictures in terminals", help: "Show those that programs send (Sixel and iTerm2's way)" },

  { key: "even-splits", type: "bool", default: false, label: "Even splits", help: "Give panes in a row the same size when one opens or closes" },
  { key: "grow-focused", type: "number", default: null, min: 50, max: 90, step: 5, whole: true, label: "Grow the focused pane", help: "To this percentage of its tab. auto: never" },
  { key: "swipe", type: "choice", options: ["tabs", "workspaces", "off"], default: "tabs", label: "Swipe sideways", help: "With two fingers on a touchpad: to the next tab or workspace" },

  { section: "Keyboard" },
  { key: "workspace-keys", type: "choice", options: ["auto", "alt", "ctrl", "cmd", "ctrl+shift", "ctrl+alt", "none"], default: "auto", label: "Workspace 1 to 9 with", help: "auto: Alt, or Cmd on a Mac. Ctrl takes those keys from programs" },
  { key: "tab-keys", type: "choice", options: ["none", "alt", "ctrl", "cmd", "ctrl+shift", "ctrl+alt"], default: "none", label: "Tab 1 to 9 with", help: "Not the same as for workspaces" },
  { key: "option-key", type: "choice", options: ["alt", "left-alt", "right-alt", "text"], default: "alt", label: "Option key (Mac)", help: "alt: for programs, as Alt. text: for characters such as @ and ~. left-alt, right-alt: only that one is Alt" },
  { key: "shortcuts", type: "text", default: null, valid: readShortcuts, label: "Shortcuts", help: "Your own, e.g. split-right: Ctrl+Alt+S, find: none. The names: maeve config keys" },
  { key: "global-shortcut", type: "text", default: null, valid: readShortcut, label: "Show or hide Maeve", help: "Works from any app, e.g. F12. On Wayland, set your desktop to run: maeve toggle" },

  { key: "full-screen-keys", type: "text", default: null, valid: readKeyList, label: "Keys for full-screen programs", help: "Shortcuts that vim and the like get instead of Maeve, e.g. Ctrl+PageUp, Ctrl+PageDown" },

  { section: "Window" },
  { key: "show-top-bar", type: "bool", default: true, label: "Top bar", help: "The title and buttons above the terminals. Without the bar, the command palette has them all" },
  { key: "window-style", type: "choice", options: ["normal", "dropdown"], default: "normal", label: "Style", help: "dropdown: along the top of the screen, above other windows, for the show or hide shortcut" },
  { key: "dropdown-height", type: "number", default: 50, min: 20, max: 100, step: 5, label: "Dropdown height", help: "In percent of the screen", when: { "window-style": "dropdown" } },
  { key: "dropdown-hides", type: "bool", default: true, label: "Hide when you leave it", help: "Clicking another window hides the dropdown", when: { "window-style": "dropdown" } },

  { key: "status-bar", type: "bool", default: false, label: "Status bar", help: "At the foot of the window: folder, branch, and what the pane's last command did" },
  { key: "status-command", type: "text", default: null, label: "Your own in it", help: "A command run every 5 seconds in the pane's folder; its first line shows", when: { "status-bar": true } },

  { section: "Sidebar" },
  { key: "sidebar-position", type: "choice", options: ["left", "right", "top", "bottom"], default: "left", label: "Side", help: "Which side of the window it is on. At the top or bottom, workspaces are in a row" },
  { key: "sidebar-text-size", type: "number", default: 100, min: 70, max: 200, step: 5, label: "Text size", help: "In percent, 70 to 200" },
  { key: "status-colours", type: "text", default: null, valid: readStatusColours, label: "Status colours", help: "e.g. running: blue, needs-input: #ff8800, ready: gray" },
  { key: "selected-colour", type: "text", default: null, valid: readOneColour, label: "Current workspace", help: "The colour it is marked with" },
  { key: "folder-colours", type: "text", default: null, valid: readFolderColours, label: "Colours by folder", help: "For workspaces there, e.g. ~/work: blue, ~/code/maeve: #ff8800" },
  { key: "show-git", type: "bool", default: true, label: "Branch and pull request", help: "Show them on each workspace" },
  { key: "show-tickets", type: "bool", default: true, label: "Jira tickets", help: "Link to those that an agent's conversation or the branch is about" },
  { key: "jira-url", type: "text", default: null, valid: (s) => (readSite(s) ? { value: readSite(s) } : { error: `"${s}" is not an address like https://example.atlassian.net` }), label: "Your Jira", help: "Its address. auto: found out from links in your conversations", when: { "show-tickets": true } },
  { key: "show-tests", type: "bool", default: true, label: "Failing tests", help: "Say in amber when tests that you or an agent ran here fail, before CI does" },
  { key: "show-ci", type: "bool", default: true, label: "CI status", help: "Look up GitHub Actions with the gh command" },
  { key: "show-ports", type: "bool", default: true, label: "Listening ports", help: "Show ports opened by programs in the workspace" },
  { key: "show-commands", type: "bool", default: true, label: "Running commands", help: "Show what each terminal is running" },
  { key: "show-preview", type: "bool", default: true, label: "Live preview", help: "Show the latest lines of each workspace's terminals" },
  { key: "hover-preview", type: "bool", default: true, label: "Preview on hover", help: "Point at a workspace to see its terminals" },

  { key: "setup-worktrees", type: "bool", default: true, label: "Set up new worktrees", help: "Copy .env files (or what .worktreeinclude names) and install packages, once you allowed the command" },
  { key: "tidy-worktrees", type: "bool", default: true, label: "Offer to remove worktrees", help: "When you close a worktree's workspace and everything in it is committed" },

  { section: "Review" },
  { key: "review-with", type: "choice", options: ["codex", "claude", "own"], default: null, label: "Second opinion from", help: "Who reviews an agent's changes when you ask. auto: another vendor than the one that made them. own: your command below" },
  { key: "review-command", type: "text", default: null, label: "Your own reviewer", help: "A command that reads a prompt with the changes on its standard input, and prints its review, e.g. ollama run qwen3-coder", when: { "review-with": "own" } },

  { section: "Notifications" },
  { key: "desktop-notifications", type: "bool", default: true, label: "Desktop notifications", help: "When an agent needs you and Maeve isn't focused" },
  { key: "notify-when-finished", type: "bool", default: true, label: "When an agent finishes", help: "Off: only when one needs you" },
  { key: "notification-sound", type: "bool", default: true, label: "Sound", help: "Play the system's sound with them" },
  { key: "sound-file", type: "text", default: null, label: "Your own sound", help: "Instead of the system's, e.g. ~/ping.ogg", when: { "notification-sound": true } },
  { key: "notify-on-bell", type: "bool", default: true, label: "Terminal bell", help: "Treat the bell as a notification" },

  { section: "Phone" },
  { key: "phone", type: "choice", options: ["off", "tailscale", "network"], default: "off", label: "Use from your phone", help: "A web page to answer agents from; its link: Use from Your Phone, in the command palette. network: the local one, without encryption" },
  { key: "phone-port", type: "number", default: 7483, min: 1024, max: 65535, step: 1, whole: true, label: "Port", help: "Where the page is", when: { phone: ["tailscale", "network"] } },

  { section: "System monitor" },
  { key: "show-system", type: "bool", default: true, label: "System monitor", help: "Show CPU and memory above the usage panel" },
  { key: "show-gpu", type: "choice", options: ["always", "auto", "never"], default: "always", label: "GPU", help: "auto: only while a local model is running, so not for Claude, Codex and the like" },

  { section: "Usage" },
  { key: "show-usage", type: "bool", default: true, label: "Usage panel", help: "Show token usage at the bottom of the sidebar" },
  { key: "usage-period", type: "choice", options: ["5h", "24h", "7d", "30d"], default: "7d", label: "Period", help: "How far back to add up and compare usage" },
  { key: "usage-vendors", type: "list", options: VENDOR_IDS, default: null, label: "Vendors", help: `Which to show: auto, or a list from ${VENDOR_IDS.join(", ")}` },
];
const BY_KEY = new Map(SETTINGS.filter((s) => s.key).map((s) => [s.key, s]));
const defaults = () => Object.fromEntries([...BY_KEY.values()].map((s) => [s.key, s.default]));

const normKey = (k) => k.trim().toLowerCase().replace(/_/g, "-");

/** {value} for what was typed (a string, or already the right type), or {error}. */
function check(key, raw) {
  const s = BY_KEY.get(key);
  if (!s) {
    const near = [...BY_KEY.keys()].find((k) => k.includes(key) || key.includes(k));
    return { error: `unknown setting "${key}"${near ? ` (did you mean ${near}?)` : ""}` };
  }
  const text = (Array.isArray(raw) ? raw.join(", ") : String(raw ?? "auto")).trim();
  if (/[\r\n]/.test(text)) return { error: `${key} must be a single line` };
  if (s.default === null && (text === "" || text.toLowerCase() === "auto")) return { value: null };
  const low = text.toLowerCase();
  switch (s.type) {
    case "bool":
      if (["true", "yes", "on"].includes(low)) return { value: true };
      if (["false", "no", "off"].includes(low)) return { value: false };
      return { error: `${key} must be true or false, not "${text}"` };
    case "number": {
      const n = Number(text);
      if (text === "" || !Number.isFinite(n) || n < s.min || n > s.max || (s.whole && !Number.isInteger(n))) {
        return { error: `${key} must be a ${s.whole ? "whole " : ""}number from ${s.min} to ${s.max}, not "${text}"` };
      }
      return { value: n };
    }
    case "choice":
      return s.options.includes(low) ? { value: low } : { error: `${key} must be one of ${s.options.join(", ")}, not "${text}"` };
    case "list": {
      const items = [...new Set(low.split(/[\s,]+/).filter(Boolean))];
      const bad = items.find((x) => !s.options.includes(x));
      return bad ? { error: `${key}: "${bad}" is not one of ${s.options.join(", ")}` } : { value: items };
    }
    default:
      if (!text) return { error: `${key} is empty` };
      const r = s.valid?.(text);
      return r?.error ? { error: `${key}: ${r.error}` } : { value: r?.value ?? text }; // in its usual spelling, if it has one
  }
}

/** "key = value  # note" -> {key, raw, note}, or null for anything else. #ff8800 is no note. */
function readLine(line) {
  const m = line.match(/^\s*([A-Za-z][\w-]*)\s*=\s*(.*?)\s*$/);
  if (!m) return null;
  const quoted = m[2].match(/^"([^"]*)"\s*(#.*)?$/);
  if (quoted) return { key: normKey(m[1]), raw: quoted[1], note: quoted[2] || "" };
  const plain = m[2].match(/^(.*?)(?:(?:^|\s+)(#(?![0-9a-f]{6}(?:[\s,]|$)).*))?$/i);
  return { key: normKey(m[1]), raw: plain[1], note: plain[2] || "" };
}

/** The file's text -> {values, problems: [{line, message}]}. A bad line keeps the default. */
function parse(text) {
  const values = defaults();
  const problems = [];
  text.replace(/^\uFEFF/, "").split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith("#")) return;
    const l = readLine(line);
    const r = l ? check(l.key, l.raw) : { error: `expected "setting = value", found "${line.trim()}"` };
    if (r.error) problems.push({ line: i + 1, message: r.error });
    else values[l.key] = r.value;
  });
  return { values, problems };
}

function format(value) {
  if (value === null) return "auto";
  const s = Array.isArray(value) ? value.join(", ") : String(value);
  return /(^|\s)#|^\s|\s$/.test(s) ? `"${s}"` : s;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The text with settings changed: {key: checked value}. A default is commented out. */
function update(text, changes) {
  const lines = text.split(/\r?\n/);
  for (const [key, value] of Object.entries(changes)) {
    const active = [];
    let commented = -1;
    lines.forEach((line, i) => {
      if (readLine(line)?.key === key) active.push(i);
      else if (/^\s*#/.test(line) && readLine(line.replace(/^\s*#\s*/, ""))?.key === key) commented = i;
    });
    if (same(value, BY_KEY.get(key).default)) {
      for (const i of active) lines[i] = `# ${key} = ${format(value)}`;
      continue;
    }
    const at = active.length ? active[active.length - 1] : commented; // the last one counts
    const note = active.length ? readLine(lines[at]).note : "";
    const line = `${key} = ${format(value)}${note ? `  ${note}` : ""}`;
    if (at >= 0) lines[at] = line;
    else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push(line, "");
    }
  }
  return lines.join("\n");
}

/** Settings for the old "appearance" (system, light or dark) and its two themes. */
function fromAppearance(mode, dark = BY_KEY.get("dark-theme").default, light = BY_KEY.get("light-theme").default) {
  return { theme: mode === "light" ? light : dark, "match-system": mode === "system" };
}

/** Bring an older file up to date: its "appearance" line becomes theme and match-system. */
function migrate(text) {
  const lines = text.split(/\r?\n/);
  const uncomment = (line) => line.replace(/^\s*#\s*/, "");
  const old = lines.map((line, i) => i).filter((i) => readLine(uncomment(lines[i]))?.key === "appearance");
  if (!old.length) return text;
  const active = old.filter((i) => !/^\s*#/.test(lines[i]));
  const at = active.length ? active[active.length - 1] : old[old.length - 1]; // the last one counts
  const has = new Set(lines.map((line) => readLine(line)?.key));
  const { values } = parse(text);
  const changes = fromAppearance(active.length ? readLine(lines[at]).raw.toLowerCase() : "dark", values["dark-theme"], values["light-theme"]);
  for (const k of Object.keys(changes)) if (has.has(k)) delete changes[k];
  const help = (key) => `# ${BY_KEY.get(key).help}`;
  const out = [];
  lines.forEach((line, i) => {
    if (i === at) {
      if (/^# Follow the system, or always use/.test(out[out.length - 1] || "")) out.pop();
      const note = active.length && readLine(line).note;
      if (note) out.push(note);
      for (const [j, key] of ["theme", "match-system"].entries()) {
        if (has.has(key)) continue;
        if (j && out.length) out.push("");
        out.push(help(key), `# ${key} = ${format(BY_KEY.get(key).default)}`);
      }
    } else if (old.includes(i)) return;
    else if (line === "# See them all with: maeve theme list" && /^#?\s*dark-theme\b/.test(lines[i + 1] || "")) out.push(help("dark-theme"));
    else if (line === "# Used when the appearance is light") out.push(help("light-theme"));
    else out.push(line);
  });
  return update(out.join("\n"), changes);
}

/** A new settings file: every setting, explained, commented out at its default. */
function template(where) {
  const out = [
    "# Maeve settings",
    `# This file: ${where}`,
    "#",
    "# Remove the # in front of a setting to change it. Changes apply when you save.",
    "# The same settings are in the app (the sliders button, top right), which edits this file.",
    "",
  ];
  for (const s of SETTINGS) {
    if (s.section) out.push("", `# ---------- ${s.section} ----------`, "");
    else {
      const range = s.type === "choice" ? ` (${s.options.join(", ")})` : "";
      out.push(`# ${s.help}${range}`, `# ${s.key} = ${format(s.default)}`, "");
    }
  }
  return out.join("\n");
}

module.exports = { SETTINGS, BY_KEY, defaults, normKey, check, parse, update, fromAppearance, migrate, template, format, same };
