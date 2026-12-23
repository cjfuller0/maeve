// Copied text, tidied.
"use strict";

/** Lines that a program wrapped to fit, as the one line they were: for commands and links
 * out of an agent's answer. cols: the terminal's width. */
function oneLine(text, cols = 80) {
  // a frame around it isn't part of it
  const lines = text.split(/\r?\n/).map((l) => ({ full: l.trimEnd(), text: l.replace(/^[\s│┃|▌>⎿]*(?=\S)/, "").replace(/\s*[│┃]?\s*$/, "") })).filter((l) => l.text);
  let out = "";
  lines.forEach((l, i) => {
    if (!i) return void (out = l.text);
    const before = lines[i - 1];
    const last = before.text.match(/\S+$/)?.[0] || "";
    if (/(^|\s)\\$/.test(before.text)) out = `${out.replace(/\s*\\$/, "")} ${l.text}`;
    // cut in the middle of something, not between words
    else if (before.full.length >= cols || (/:\/\//.test(last) && before.full.length >= cols - 6)) out += l.text;
    else out += ` ${l.text}`;
  });
  return out;
}

module.exports = { oneLine };
