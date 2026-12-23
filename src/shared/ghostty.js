// Ghostty's files: its themes (the user's own go in Maeve's themes folder, in the same
// format) and its config, for `maeve config import-ghostty`.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const hex = (v) => {
  const s = String(v || "").trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) return s.replace(/./g, "$&$&");
  return /^[0-9a-f]{6}$/.test(s) ? s : "";
};

/** "key = value" lines -> [[key, value]]. */
function lines(text) {
  return text.split(/\r?\n/).map((l) => l.match(/^\s*([a-z][a-z0-9-]*)\s*=\s*(.*?)\s*$/)).filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")]);
}

/** Colour lines -> the form themes-ghostty.js has ("bg fg cursor …16 colours"), or null
 * if some are missing. base: such a string to start from. */
function colours(pairs, base = "") {
  const c = base ? base.split(" ") : Array(22).fill("");
  const at = { background: 0, foreground: 1, "cursor-color": 2, "cursor-text": 3, "selection-background": 4, "selection-foreground": 5 };
  for (const [k, v] of pairs) {
    if (k in at) c[at[k]] = hex(v) || c[at[k]];
    const p = k === "palette" && v.match(/^(\d+)\s*=\s*(.+)$/);
    if (p && +p[1] < 16) c[6 + +p[1]] = hex(p[2]) || c[6 + +p[1]];
  }
  return c[0] && c[1] && c.slice(6).every(Boolean) ? c.join(" ") : null;
}

/** The themes in a folder: {name: colours}. */
function themesIn(dir) {
  const out = {};
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => !n.startsWith(".")).sort();
  } catch {
    /* none */
  }
  for (const n of names) {
    try {
      const f = path.join(dir, n);
      const c = fs.statSync(f).size < 65536 && colours(lines(fs.readFileSync(f, "utf8")));
      if (c) out[n] = c;
    } catch {
      /* not a theme */
    }
  }
  return out;
}

function configFiles(home = os.homedir()) {
  const base = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  const dirs = [path.join(base, "ghostty"), path.join(home, "Library", "Application Support", "com.mitchellh.ghostty")];
  return dirs.flatMap((d) => ["config", "config.ghostty"].map((n) => path.join(d, n))).filter((f) => fs.existsSync(f));
}

/** Every line of a config, with the files it includes. */
function readConfig(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const own = lines(text);
  const more = own.filter(([k, v]) => k === "config-file" && v).flatMap(([, v]) => {
    const f = v.replace(/^\?/, "").replace(/^~(?=\/)/, os.homedir());
    return readConfig(path.resolve(path.dirname(file), f), seen);
  });
  return [...own, ...more]; // Ghostty too reads included files last
}

/** What of a Ghostty config Maeve has too: {settings, colours, skipped}. findTheme(name)
 * gives {name, dark, colours}; colours: set if the config changes a theme's own. */
function fromConfig(pairs, findTheme) {
  const settings = {};
  const last = new Map(pairs);
  const fonts = pairs.filter(([k, v]) => k === "font-family" && v).map(([, v]) => v);
  if (fonts.length) settings["font-family"] = fonts[0];
  const n = Number(last.get("font-size"));
  if (n) settings["font-size"] = Math.round(n * (process.platform === "darwin" ? 1 : 4 / 3)); // points there, pixels here
  const shape = { block: "block", bar: "bar", underline: "underline", block_hollow: "block" }[last.get("cursor-style")];
  if (shape) settings["cursor-style"] = shape;
  if (/^(true|false)$/.test(last.get("cursor-style-blink") || "")) settings["cursor-blink"] = last.get("cursor-style-blink") === "true";
  if (last.has("copy-on-select")) settings["copy-on-select"] = last.get("copy-on-select") !== "false";
  if (/^\/\S+$/.test(last.get("command") || "")) settings.shell = last.get("command");
  const missing = [];
  const theme = (name) => {
    const t = name && findTheme(name.trim());
    if (name && !t) missing.push(name.trim());
    return t;
  };
  let base = null;
  const want = last.get("theme") || "";
  const pair = Object.fromEntries(want.split(",").map((x) => x.trim().match(/^(light|dark):(.+)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  if (pair.light && pair.dark) {
    const [l, d] = [theme(pair.light), theme(pair.dark)];
    if (l && d) Object.assign(settings, { "match-system": true, "light-theme": l.name, "dark-theme": d.name });
  } else if (want) {
    base = theme(want);
    if (base) Object.assign(settings, { theme: base.name, "match-system": false });
  }
  const own = pairs.filter(([k]) => ["background", "foreground", "palette", "cursor-color", "cursor-text", "selection-background", "selection-foreground"].includes(k));
  const changed = own.length && !settings["match-system"] ? colours(own, base?.colours) : null;
  if (changed) Object.assign(settings, { theme: "My Ghostty", "match-system": false });
  return { settings, colours: changed, missing };
}

module.exports = { colours, lines, themesIn, configFiles, readConfig, fromConfig };
