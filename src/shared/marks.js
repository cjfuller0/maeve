// Where commands begin and end in a terminal: shells say so with OSC 133 (A: prompt, B: what
// is typed, C: its output, D: the end and exit code). See src/main/shell.js.
"use strict";

const MAX = 2000;

class Marks {
  constructor(term) {
    this.term = term;
    this.all = []; // {prompt, input: {marker, x}, output, end, code}
    term.parser.registerOscHandler(133, (data) => {
      this.said(data);
      return true;
    });
  }

  here() {
    return this.term.registerMarker(0);
  }

  said(data) {
    if (this.term.buffer.active.type === "alternate") return;
    const [what, code] = data.split(";");
    const cur = this.all[this.all.length - 1];
    if (what === "A") {
      // the same prompt drawn again, after Ctrl+C or a resize
      if (cur && !cur.output) this.drop(this.all.pop());
      this.all.push({ prompt: this.here() });
      if (this.all.length > MAX) this.drop(this.all.shift());
    } else if (!cur) return;
    else if (what === "B") cur.input = { marker: this.here(), x: this.term.buffer.active.cursorX };
    else if (what === "C" && !cur.output) cur.output = this.here();
    else if (what === "D" && cur.output && !cur.end) {
      const { cursorX } = this.term.buffer.active;
      cur.end = this.here();
      cur.partial = cursorX > 0; // its last line has no newline
      cur.code = code === undefined || code === "" ? null : +code;
    }
  }

  drop(m) {
    for (const k of [m.prompt, m.input?.marker, m.output, m.end]) k?.dispose();
  }

  /** Those still in the scrollback. */
  alive() {
    this.all = this.all.filter((m) => m.prompt && !m.prompt.isDisposed && m.prompt.line >= 0);
    return this.all;
  }

  lines(from, to) {
    const buf = this.term.buffer.active;
    const out = [];
    for (let y = from; y <= to; y++) {
      const line = buf.getLine(y);
      if (!line) break;
      const s = line.translateToString(!buf.getLine(y + 1)?.isWrapped);
      if (line.isWrapped && out.length) out[out.length - 1] += s;
      else out.push(s);
    }
    return out.join("\n");
  }

  /** {command, output, code, from, to}: a command's text and what it printed. */
  read(m) {
    if (!m?.output) return null;
    const first = m.output.line;
    const last = m.end ? m.end.line - (m.partial ? 0 : 1) : this.term.buffer.active.baseY + this.term.buffer.active.cursorY;
    let command = "";
    if (m.input && !m.input.marker.isDisposed) {
      const top = this.term.buffer.active.getLine(m.input.marker.line);
      const typed = this.lines(m.input.marker.line, first - 1);
      command = typed.slice(top ? top.translateToString(false, 0, m.input.x).length : 0).trim();
    }
    return { command, output: last < first ? "" : this.lines(first, last), code: m.end ? m.code : null, running: !m.end, from: first, to: Math.max(first, last) };
  }

  /** The last command that ran, or runs. */
  last() {
    return this.read(this.alive().findLast((m) => m.output));
  }

  /** The command at a line: the one whose prompt is at or above it. */
  at(y) {
    return this.read(this.alive().findLast((m) => m.output && m.prompt.line <= y));
  }

  /** Scroll to the prompt before what shows (d < 0) or after it. */
  jump(d) {
    const buf = this.term.buffer.active;
    const tops = this.alive().map((m) => m.prompt.line);
    const to = d < 0 ? tops.findLast((y) => y < buf.viewportY) : tops.find((y) => y > buf.viewportY);
    if (to !== undefined) this.term.scrollToLine(Math.min(to, buf.baseY));
    else if (d > 0) this.term.scrollToBottom();
    return to;
  }
}

module.exports = { Marks };
