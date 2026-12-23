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

module.exports = { NAMES, readColour, readFolderColours, folderColour };
