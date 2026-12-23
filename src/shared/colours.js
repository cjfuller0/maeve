// Colours a workspace can have, by name or as #rrggbb.
"use strict";
const NAMES = ["blue", "green", "yellow", "orange", "red", "purple", "pink", "gray"]; // GROUP_COLORS has them

/** A colour in its usual spelling, or null. */
function readColour(text) {
  const s = String(text || "").trim().toLowerCase().replace("grey", "gray");
  return NAMES.includes(s) || /^#[0-9a-f]{6}$/.test(s) ? s : null;
}

/** "~/work: blue, ~/x: #ff8800" -> {rules: [[folder, colour]]} or {error}. Deepest first. */
function readFolderColours(text) {
  const rules = [];
  for (const item of String(text || "").split(",").filter((x) => x.trim())) {
    const m = item.match(/^\s*(.+?)\s*:\s*(\S+)\s*$/);
    if (!m) return { error: `expected "folder: colour", found "${item.trim()}"` };
    const c = readColour(m[2]);
    if (!c) return { error: `"${m[2]}" is not a colour (${NAMES.join(", ")}, or like #ff8800)` };
    rules.push([m[1].replace(/(.)\/+$/, "$1"), c]);
  }
  return { rules: rules.sort((a, b) => b[0].length - a[0].length) };
}

/** The colour the rules give a folder, or null. */
function folderColour(rules, dir, home) {
  for (const [f, c] of rules) {
    const at = f.replace(/^~(?=\/|$)/, home);
    if (dir === at || dir.startsWith(at === "/" ? "/" : `${at}/`)) return c;
  }
  return null;
}

const STATUSES = { running: /^(running|working)$/i, "needs-input": /^(needs input|waiting for you)$/i, ready: /^(ready|waiting|idle)$/i };

/** "running: blue, ready: #aaaaaa" -> {map: {status: colour}} or {error}. */
function readStatusColours(text) {
  const map = {};
  for (const item of String(text || "").split(",").filter((x) => x.trim())) {
    const m = item.match(/^\s*([a-z][a-z -]*?)\s*:\s*(\S+)\s*$/i);
    const key = m?.[1].toLowerCase().replace(/ /g, "-");
    if (!m || !Object.hasOwn(STATUSES, key)) return { error: `expected "status: colour", with ${Object.keys(STATUSES).join(", ")}; found "${item.trim()}"` };
    const c = readColour(m[2]);
    if (!c) return { error: `"${m[2]}" is not a colour (${NAMES.join(", ")}, or like #ff8800)` };
    map[key] = c;
  }
  return { map };
}

/** The colour the user gave a status by its text, or null. */
const statusColour = (map, value) => map[Object.keys(STATUSES).find((k) => STATUSES[k].test(value))] || null;

/** For a setting that is one colour. */
function readOneColour(text) {
  const c = readColour(text);
  return c ? { value: c } : { error: `"${text}" is not a colour (${NAMES.join(", ")}, or like #ff8800)` };
}

module.exports = { readStatusColours, statusColour, readOneColour, NAMES, readColour, readFolderColours, folderColour };
