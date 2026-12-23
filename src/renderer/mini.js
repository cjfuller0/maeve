// The small live view of each workspace in the sidebar: the latest lines of its terminals,
// in their colours, with splits where they are. The text is cropped, not shrunk to dust.
import { mix } from "./themes.js";

const FONT = 8; // px
const LINE = 10;
const PAD = 5;
export const MINI_LINES = 5;

const RULE = /^[\s\u2500-\u257f\u2580-\u259f_-]*$/u;
const PROMPT = /^\s*[│┃]?\s*[❯›>](\s|$)/u;

/**
 * Which screen lines are worth showing, as indexes, at most n, the last ones. Blank lines
 * and rules go. An agent's empty prompt box and the hints under it go too, since they are
 * always there and say nothing.
 */
export function pickLines(lines, n, agent = false) {
  let end = lines.length;
  if (agent) {
    for (let i = lines.length - 1; i > 0; i--) {
      if (!PROMPT.test(lines[i])) continue;
      // a box: a rule right above it, maybe with a title in it
      if (/^\s*[╭┌]?[─━▔▄]{3}/u.test(lines[i - 1])) end = i - 1;
      break;
    }
  }
  const out = [];
  for (let i = end - 1; i >= 0 && out.length < n; i--) if (!RULE.test(lines[i])) out.unshift(i);
  return out;
}

/** The 256-colour palette beyond the theme's 16. */
function paletteColor(i, theme) {
  const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  if (i < 8) return theme[NAMES[i]];
  if (i < 16) return theme[`bright${NAMES[i - 8][0].toUpperCase()}${NAMES[i - 8].slice(1)}`];
  if (i >= 232) return `rgb(${Array(3).fill(8 + (i - 232) * 10).join()})`;
  const v = (n) => (n ? 55 + n * 40 : 0);
  const c = i - 16;
  return `rgb(${v(Math.floor(c / 36))},${v(Math.floor(c / 6) % 6)},${v(c % 6)})`;
}
const hex = (n) => `#${n.toString(16).padStart(6, "0")}`;

export class Mini {
  constructor(app, ws) {
    this.app = app;
    this.ws = ws;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "mini";
    this.canvas.setAttribute("aria-hidden", "true");
    this.key = "";
  }

  /** Put the canvas in its place in the sidebar row, and redraw it if anything changed. */
  show(holder) {
    if (this.canvas.parentNode !== holder) holder.replaceChildren(this.canvas);
    const w = holder.clientWidth;
    const h = holder.clientHeight;
    if (!w || !h) return;
    const key = [w, h, devicePixelRatio, this.app.settings["sidebar-text-size"], this.app.theme.name, this.app.font.family, ...this.ws.panes.map((p) => `${p.id}${p.lastOutput}${p.vendors.length}`),
      JSON.stringify(this.ws.root, (k, v) => (k === "pane" ? v.id : k === "el" ? undefined : v))].join("|");
    // output reaches the screen a moment after it arrives: look once more after the last of it
    const settled = this.ws.panes.every((p) => Date.now() - (p.lastOutput || 0) > 300);
    if (key === this.key && this.settled) return;
    this.key = key;
    this.settled = settled;
    const r = devicePixelRatio * (this.app.settings["sidebar-text-size"] / 100);
    this.canvas.width = Math.round(w * r);
    this.canvas.height = Math.round(h * r);
    const g = this.canvas.getContext("2d");
    g.scale(r, r);
    g.font = `${FONT}px ${this.app.font.family}`;
    g.textBaseline = "middle";
    this.cell = g.measureText("m").width;
    this.node(g, this.ws.root, 0, 0, w, h);
  }

  node(g, n, x, y, w, h) {
    if (!n.split) return this.pane(g, n.pane, x, y, w, h);
    g.fillStyle = mix(this.app.theme.vars["--bg"], this.app.theme.vars["--fg"], 0.2);
    if (n.split === "h") {
      const a = Math.round(w * n.ratio);
      this.node(g, n.a, x, y, a, h);
      this.node(g, n.b, x + a + 1, y, w - a - 1, h);
      g.fillStyle = mix(this.app.theme.vars["--bg"], this.app.theme.vars["--fg"], 0.2);
      g.fillRect(x + a, y, 1, h);
    } else {
      // whole lines on both sides
      const lines = Math.max(1, Math.floor((h - PAD) / LINE));
      const a = Math.min(h - LINE, Math.max(1, Math.min(lines - 1, Math.round(lines * n.ratio))) * LINE + PAD / 2);
      this.node(g, n.a, x, y, w, a);
      this.node(g, n.b, x, y + a, w, h - a);
      g.fillStyle = mix(this.app.theme.vars["--bg"], this.app.theme.vars["--fg"], 0.2);
      g.fillRect(x, y + a, w, 1);
    }
  }

  pane(g, p, x, y, w, h) {
    if (!p.term) {
      g.fillStyle = this.app.theme.vars["--fg"];
      g.fillText(p.title || "Browser", x + PAD, y + h / 2 - LINE / 2, w - PAD * 2);
      g.fillStyle = this.app.theme.vars["--ring"];
      g.fillText(p.url.replace(/^https?:\/\//, ""), x + PAD, y + h / 2 + LINE / 2, w - PAD * 2);
      return;
    }
    const buf = p.term.buffer.active;
    const rows = Array.from({ length: p.term.rows }, (_, i) => buf.getLine(buf.baseY + i));
    const n = Math.max(1, Math.floor((h - 2) / LINE));
    const text = rows.map((l) => l?.translateToString(true) || "");
    const picked = pickLines(text, n, p.vendors.length > 0 && !p.asking);
    // what every line is indented by is wasted here
    const indent = Math.min(...picked.map((i) => text[i].search(/\S/)));
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    const top = y + (h - n * LINE) / 2;
    picked.forEach((i, row) => this.line(g, rows[i], indent, x + PAD, top + row * LINE, w - PAD));
    g.restore();
  }

  line(g, line, from, x, y, w) {
    const { term } = this.app.theme;
    const bg0 = this.app.theme.vars["--bg"];
    const cols = Math.min(line.length - from, Math.ceil(w / this.cell));
    let cell;
    let run = "";
    let runX = 0;
    let runColor = null;
    const flush = () => {
      if (run.trim()) {
        g.fillStyle = runColor;
        g.fillText(run, x + runX * this.cell, y + LINE / 2);
      }
      run = "";
    };
    for (let c = 0; c < cols; c++) {
      cell = line.getCell(c + from, cell);
      if (!cell || !cell.getWidth()) continue; // the second half of a wide character
      const color = (kind, fallback) => (cell[`is${kind}RGB`]() ? hex(cell[`get${kind}Color`]())
        : cell[`is${kind}Palette`]() ? paletteColor(cell[`get${kind}Color`](), term) : fallback);
      let fg = color("Fg", term.foreground);
      let bg = color("Bg", null);
      if (cell.isInverse()) [fg, bg] = [bg || bg0, fg];
      if (cell.isDim() && fg[0] === "#") fg = mix(fg, bg0, 0.45);
      if (bg) {
        g.fillStyle = bg;
        g.fillRect(x + c * this.cell, y, this.cell * cell.getWidth() + 0.5, LINE);
      }
      const ch = cell.getChars() || " ";
      // runs of plain text go in one call; anything else is placed on its own column
      if (fg !== runColor || ch.charCodeAt(0) > 126 || !run) {
        flush();
        runX = c;
        runColor = fg;
      }
      run += ch;
      if (ch.charCodeAt(0) > 126) flush();
    }
    flush();
  }
}

export const miniHeight = MINI_LINES * LINE + 4;
