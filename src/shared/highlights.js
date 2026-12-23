// The highlights setting: words or /patterns/ to colour in terminals.
"use strict";
const { readColour, NAMES } = require("./colours");

/** 'error: red, /took \d+ms/: yellow' -> {rules: [{re, color}]} or {error}. */
function readHighlights(text) {
  const rules = [];
  let rest = String(text || "").trim();
  while (rest) {
    const m = rest.match(/^\/((?:\\.|[^/\\])+)\/\s*:\s*([^\s,]+)\s*(?:,\s*|$)/) || rest.match(/^([^,]+?)\s*:\s*([^\s,]+)\s*(?:,\s*|$)/);
    if (!m) return { error: `expected "word: colour" or "/pattern/: colour", found "${rest.slice(0, 40)}"` };
    const color = readColour(m[2]);
    if (!color) return { error: `"${m[2]}" is not a colour (${NAMES.join(", ")}, or like #ff8800)` };
    try {
      rules.push({ re: new RegExp(rest[0] === "/" ? m[1] : m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), color });
    } catch (e) {
      return { error: e.message };
    }
    rest = rest.slice(m[0].length);
  }
  return { rules };
}

/** Where the rules match in a line: [[from, length, colour]], the first rule wins. */
function matches(rules, line) {
  const out = [];
  for (const { re, color } of rules) {
    re.lastIndex = 0;
    for (let m; out.length < 50 && (m = re.exec(line)); ) {
      if (!m[0]) { re.lastIndex++; continue; }
      const at = m.index, end = at + m[0].length;
      if (!out.some(([a, n]) => at < a + n && a < end)) out.push([at, end - at, color]);
    }
  }
  return out;
}

module.exports = { readHighlights, matches };
