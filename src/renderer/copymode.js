// Selecting text in a terminal with the keyboard, with vi's keys.
import { el } from "./util.js";

const HELP = "h j k l  w b e  0 $  g G  Ctrl+U Ctrl+D   v select  V lines  y copy  / find  Esc leave";

/** Where a word motion ends up in text, from column x: null if it is not on this line. */
export function wordMove(text, x, key) {
  const kind = (c) => (c === undefined || /\s/.test(c) ? 0 : /[\w\u00c0-\uffff]/.test(c) ? 1 : 2);
  let i = x;
  if (key === "w") {
    const k = kind(text[i]);
    while (i < text.length && k && kind(text[i]) === k) i++;
    while (i < text.length && !kind(text[i])) i++;
    return i < text.length ? i : null;
  }
  if (key === "e") {
    i++;
    while (i < text.length && !kind(text[i])) i++;
    if (i >= text.length) return null;
    while (i + 1 < text.length && kind(text[i + 1]) === kind(text[i])) i++;
    return i;
  }
  i--;
  while (i >= 0 && !kind(text[i])) i--;
  if (i < 0) return null;
  while (i > 0 && kind(text[i - 1]) === kind(text[i])) i--;
  return i;
}

export function copyMode(pane, app) {
  const { term } = pane;
  if (!term || pane.copying) return;
  const buf = () => term.buffer.active;
  let x = buf().cursorX;
  let y = buf().baseY + buf().cursorY;
  let from = null; // {x, y, lines}
  const $at = el("div.cp-at");
  const $bar = el("div.away-note.cp-bar", { text: HELP, role: "status" });
  pane.host.append($at);
  pane.el.append($bar);
  const line = (n) => buf().getLine(n)?.translateToString(true) || "";

  const draw = () => {
    y = Math.max(0, Math.min(y, buf().length - 1));
    x = Math.max(0, Math.min(x, term.cols - 1));
    const top = buf().viewportY;
    if (y < top) term.scrollToLine(y);
    else if (y >= top + term.rows) term.scrollToLine(y - term.rows + 1);
    const screen = term.element.querySelector(".xterm-screen");
    const w = screen.clientWidth / term.cols;
    const h = screen.clientHeight / term.rows;
    const o = screen.getBoundingClientRect();
    const p = pane.host.getBoundingClientRect();
    Object.assign($at.style, { left: `${o.left - p.left + x * w}px`, top: `${o.top - p.top + (y - buf().viewportY) * h}px`, width: `${w}px`, height: `${h}px` });
    if (!from) return term.clearSelection();
    const [a, b] = from.y < y || (from.y === y && from.x <= x) ? [from, { x, y }] : [{ x, y }, from];
    if (from.lines) term.selectLines(a.y, b.y);
    else term.select(a.x, a.y, (b.y - a.y) * term.cols + b.x - a.x + 1);
  };
  const leave = () => {
    window.removeEventListener("keydown", key, true);
    pane.host.removeEventListener("pointerdown", leave);
    $at.remove();
    $bar.remove();
    pane.copying = null;
    term.clearSelection();
    term.scrollToBottom();
    pane.focus();
  };
  const word = (k) => {
    let to = wordMove(line(y), x, k);
    while (to === null) {
      const next = y + (k === "b" ? -1 : 1);
      if (next < 0 || next >= buf().length) return;
      y = next;
      const t = line(y);
      if (!t.trim()) { x = 0; return; }
      to = k === "b" ? wordMove(t, t.length, "b") : k === "e" ? wordMove(t, -1, "e") : t.search(/\S/);
    }
    x = to;
  };
  const find = () => {
    const input = el("input.find-input", { placeholder: "Find", spellcheck: "false" });
    const go = () => {
      if (input.value && pane.search.findPrevious(input.value)) {
        const s = term.getSelectionPosition();
        if (s) ({ x, y } = s.start);
      }
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      if (e.key === "Enter") go();
      last = input.value || last;
      box.remove();
      finding = false;
      pane.focus(); // or the next key would end this
      draw();
    });
    const box = el("div.find", input);
    finding = true;
    pane.el.append(box);
    input.focus();
  };
  let finding = false;
  let last = "";
  const half = () => Math.floor(term.rows / 2);
  const MOVES = {
    h: () => x--, l: () => x++, j: () => y++, k: () => y--, ArrowLeft: () => x--, ArrowRight: () => x++, ArrowDown: () => y++, ArrowUp: () => y--,
    0: () => (x = 0), Home: () => (x = 0), $: () => (x = Math.max(0, line(y).length - 1)), End: () => (x = Math.max(0, line(y).length - 1)), "^": () => (x = Math.max(0, line(y).search(/\S/))),
    g: () => (y = 0), G: () => (y = buf().baseY + buf().cursorY), H: () => (y = buf().viewportY), M: () => (y = buf().viewportY + half()), L: () => (y = buf().viewportY + term.rows - 1),
    w: () => word("w"), b: () => word("b"), e: () => word("e"), PageUp: () => (y -= term.rows), PageDown: () => (y += term.rows),
    "{": () => { do y--; while (y > 0 && line(y).trim()); }, "}": () => { do y++; while (y < buf().length - 1 && line(y).trim()); },
  };
  const key = (e) => {
    if (finding || /^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
    if (!pane.hasFocus()) return leave();
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey) {
      if (e.key === "u") y -= half();
      else if (e.key === "d") y += half();
      else if (e.key === "b") y -= term.rows;
      else if (e.key === "f") y += term.rows;
      else if (e.key === "c") return leave();
    } else if (e.key === "Escape" && from) from = null;
    else if (e.key === "Escape" || e.key === "q") return leave();
    else if (e.key === "v" || e.key === "V") from = from && from.lines === (e.key === "V") ? null : { x: from?.x ?? x, y: from?.y ?? y, lines: e.key === "V" };
    else if (e.key === "y" || e.key === "Enter") {
      if (!from) from = { x: 0, y, lines: true };
      draw();
      navigator.clipboard.writeText(term.getSelection().replace(/\n$/, ""));
      return leave();
    } else if (e.key === "/") return find();
    else if ((e.key === "n" || e.key === "N") && last) {
      if (e.key === "n" ? pane.search.findPrevious(last) : pane.search.findNext(last)) ({ x, y } = term.getSelectionPosition().start);
    } else if (Object.hasOwn(MOVES, e.key)) MOVES[e.key]();
    draw();
  };
  window.addEventListener("keydown", key, true);
  pane.host.addEventListener("pointerdown", leave);
  pane.copying = leave;
  draw();
}
