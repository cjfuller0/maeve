// Maeve's settings: the one list behind the settings window, the settings file and
// `maeve config`. The file is plain "key = value" lines with # comments. Changing a
// setting from the app edits only that line, so comments and order survive.

const VENDOR_IDS = ["claude", "codex", "cursor", "gemini", "copilot", "other"];

// type: bool | number | choice | text | theme | list. A null default is written "auto".
const SETTINGS = [
  { section: "Appearance" },
  { key: "appearance", type: "choice", options: ["system", "light", "dark"], default: "dark", label: "Appearance", help: "Follow the system, or always use the light or dark theme" },
  { key: "dark-theme", type: "theme", default: "Maeve Dark", label: "Dark theme", help: "See them all with: maeve theme list" },
  { key: "light-theme", type: "theme", default: "Maeve Light", label: "Light theme", help: "Used when the appearance is light" },

  { section: "Text" },
  { key: "font-family", type: "text", default: null, label: "Font", help: "An installed monospace font, e.g. JetBrains Mono" },
  { key: "font-size", type: "number", default: null, min: 6, max: 40, step: 1, label: "Font size", help: "In pixels, 6 to 40" },
  { key: "line-height", type: "number", default: 1.12, min: 1, max: 2, step: 0.02, label: "Line height", help: "1 is tight, 2 is double spaced" },
  { key: "cursor-style", type: "choice", options: ["block", "bar", "underline"], default: "block", label: "Cursor", help: "The cursor's shape; programs can change it" },
  { key: "cursor-blink", type: "bool", default: false, label: "Blinking cursor", help: "Blink the cursor in the focused pane" },

  { section: "Terminal" },
  { key: "shell", type: "text", default: null, label: "Shell", help: "Full path, e.g. /usr/bin/fish. For new terminals; auto is your login shell" },
  { key: "scrollback", type: "number", default: 20000, min: 0, max: 1000000, step: 1000, whole: true, label: "Scrollback", help: "Lines kept per terminal" },
  { key: "copy-on-select", type: "bool", default: false, label: "Copy on select", help: "Selecting text copies it" },
  { key: "new-workspace-directory", type: "choice", options: ["current", "home"], default: "current", label: "New workspaces open in", help: "The current pane's directory, or your home directory" },

  { section: "Sidebar" },
  { key: "show-git", type: "bool", default: true, label: "Branch and pull request", help: "Show them on each workspace" },
  { key: "show-ci", type: "bool", default: true, label: "CI status", help: "Look up GitHub Actions with the gh command" },
  { key: "show-ports", type: "bool", default: true, label: "Listening ports", help: "Show ports opened by programs in the workspace" },
  { key: "show-commands", type: "bool", default: true, label: "Running commands", help: "Show what each terminal is running" },
  { key: "hover-preview", type: "bool", default: true, label: "Preview on hover", help: "Point at a workspace to see its terminals" },

  { section: "Notifications" },
  { key: "desktop-notifications", type: "bool", default: true, label: "Desktop notifications", help: "When an agent needs you and Maeve isn't focused" },
  { key: "notification-sound", type: "bool", default: true, label: "Sound", help: "Play the system's sound with them" },
  { key: "notify-on-bell", type: "bool", default: true, label: "Terminal bell", help: "Treat the bell as a notification" },

  { section: "System monitor" },
  { key: "show-system", type: "bool", default: true, label: "System monitor", help: "Show CPU and memory above the usage panel" },
  { key: "show-gpu", type: "choice", options: ["auto", "always", "never"], default: "auto", label: "GPU", help: "auto shows it while a local model is running" },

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
      return text ? { value: text } : { error: `${key} is empty` };
  }
}

/** "key = value  # note" -> {key, raw, note}, or null for anything else. */
function readLine(line) {
  const m = line.match(/^\s*([A-Za-z][\w-]*)\s*=\s*(.*?)\s*$/);
  if (!m) return null;
  const quoted = m[2].match(/^"([^"]*)"\s*(#.*)?$/);
  if (quoted) return { key: normKey(m[1]), raw: quoted[1], note: quoted[2] || "" };
  const plain = m[2].match(/^(.*?)(?:(?:^|\s+)(#.*))?$/);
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

module.exports = { SETTINGS, BY_KEY, defaults, normKey, check, parse, update, template, format, same };
