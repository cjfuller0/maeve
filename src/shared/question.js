// The question a coding agent is asking, read off its terminal screen: a list of choices
// with a pointer at one of them, as Claude Code, Codex and Gemini draw it. The choices are
// numbered, or have a line below that says Enter confirms.

const OPTION = /^(\s*)([❯›>▸●•]\s*)?(\d{1,2})[.)]\s+(\S.*)$/u;
const BORDER = /^[\s─━═╌┄╭╮╰╯┌┐└┘▔▁_-]+$/u;
const unbox = (line) => line.replace(/^\s?[│┃|▌]\s?/u, " ").replace(/\s*[│┃|]\s*$/u, "");

const HINT = /\b(enter|return|⏎|↵) to (confirm|select|choose|continue|submit)/i;

/** {options, selected, first} for a numbered list near the bottom, or null. */
function numbered(lines, last) {
  // from the bottom: the last option of the lowest list
  let end = last;
  for (let below = 0; end >= 0 && !OPTION.test(lines[end]); end--) {
    if (lines[end].trim() && !BORDER.test(lines[end]) && ++below > 6) return null;
  }
  if (end < 0) return null;
  const options = [];
  let selected = -1;
  let want = +lines[end].match(OPTION)[3];
  let first = end;
  if (want < 2) return null;
  for (let i = end, gap = 0; i >= 0 && want > 0; i--) {
    const m = lines[i].match(OPTION);
    if (m && +m[3] === want) {
      if (m[2]) {
        if (selected >= 0) return null; // two pointers: a list in some text
        selected = want - 1;
      }
      options.unshift(m[4].trim());
      first = i;
      want--;
      gap = 0;
    } else if (++gap > 4) return null; // descriptions and wrapped lines sit between options
  }
  return want || selected < 0 ? null : { options, selected, first };
}

/** The same for a list without numbers: lines that start where the pointed-at one does. */
function plain(lines, last) {
  let at = last;
  while (at >= 0 && at > last - 14 && !/^\s*[❯›]\s+\S/u.test(lines[at])) at--;
  const m = lines[at]?.match(/^(\s*[❯›]\s+)\S/u);
  if (!m) return null;
  const col = m[1].length;
  const starts = (i) => (i === at ? col : (lines[i] || "").search(/\S/));
  let first = at;
  let end = at;
  while (starts(first - 1) >= col) first--;
  while (starts(end + 1) >= col) end++;
  if (!HINT.test(lines.slice(end + 1, last + 1).join(" ").replace(/\s+/g, " "))) return null;
  while (first < at && starts(first) > col) first++;
  const options = [];
  let selected = -1;
  for (let i = first; i <= end; i++) {
    if (i === at) selected = options.length;
    if (starts(i) === col) options.push(lines[i].slice(col).trim());
  }
  return options.length < 2 ? null : { options, selected, first };
}

/**
 * {text, options: [{label, own}], selected, multi} or null. own: choosing it means typing
 * something next, which is better done in the terminal. multi: tick boxes.
 */
function readQuestion(screen) {
  const lines = screen.map(unbox);
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  const list = numbered(lines, last) || plain(lines, last);
  if (!list) return null;
  const { options, selected, first } = list;
  const text = [];
  for (let i = first - 1; i >= 0 && text.length < 14; i--) {
    if (lines[i].trim() && BORDER.test(lines[i])) {
      if (text.some((t) => t)) break;
      continue;
    }
    text.unshift(lines[i].trimEnd());
  }
  // a logo drawn in braille or blocks above a first-run question is not part of it
  for (let i = text.length - 1; i >= 0; i--) if (/[\u2800-\u28ff\u2580-\u259f]{4}/u.test(text[i])) { text.splice(0, i + 1); break; }
  while (text.length && !text[0].trim()) text.shift();
  while (text.length && !text[text.length - 1].trim()) text.pop();
  const indent = Math.min(...text.filter((t) => t.trim()).map((t) => t.match(/^\s*/)[0].length), 20);
  return {
    text: text.map((t) => t.slice(indent)).join("\n").replace(/\n{3,}/g, "\n\n"),
    options: options.map((label) => ({ label, own: /^(type something|other\b|chat about|tell (claude|codex))/i.test(label.replace(/^\[.\]\s*/, "")) })),
    selected,
    multi: options.some((o) => /^(\[[ x✓✔]\]|[☐☑☒])/iu.test(o)),
  };
}

const sameQuestion = (a, b) => !!a && !!b && a.text === b.text && a.options.length === b.options.length
  && a.options.every((o, i) => o.label === b.options[i].label);

module.exports = { readQuestion, sameQuestion };
