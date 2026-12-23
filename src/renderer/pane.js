// One terminal: an xterm.js view on a PTY that lives in the main process.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { GROUP_COLORS, el, newId } from "./util.js";
import { panesIn } from "./workspace.js";
import { acceptDrops, pasteImage } from "./drop.js";
import { pressed, optionIsAlt } from "../shared/keys.js";
import { agentActivity } from "../shared/activity.js";
import { readQuestion } from "../shared/question.js";
import { Marks } from "../shared/marks.js";
import { matches } from "../shared/highlights.js";
import { getTheme } from "./themes.js";
import { oneLine } from "../shared/text.js";
import { ImageAddon } from "@xterm/addon-image";

const api = window.maeve;

/** A path with a folder or an extension in it, and maybe a line: a/b.js:12, ./x, ~/y.md */
const FILE = /(?<![\w/:.@-])((?:~\/|\.{0,2}\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z]\w{0,9})(?::(\d+))?(?![\w/])/g;

export class Pane {
  constructor(ws, { id, cwd, run, claude, status, name, resume, asleep }, app) {
    this.ws = ws;
    this.app = app;
    this.id = /^[0-9a-f]{12}$/.test(id || "") ? id : newId();
    this.startCwd = cwd || (ws.ssh ? "~" : app.env.home);
    this.curCwd = this.startCwd;
    this.run = run || null;
    this.name = name || null;
    this.known = !!id; // it was here before
    this.asleep = asleep || null; // the Claude session to go on with when it wakes
    this.resume = resume || null; // what `maeve resume set` said to start when it is back
    this.claude = claude || null; // Claude Code session id, for restore
    this.status = {}; // key -> {value, icon, color, priority, owner}
    this.osc = null; // {state, pct} from OSC 9;4
    this.asking = null; // {question, text, t}: what its agent is waiting for
    this.fg = null;
    this.procs = [];
    this.vendors = [];
    this.unreadAt = 0;
    this.title = "";
    this.savedStatus = status || null; // good again if the terminal turns out to be still running
    this.spawned = false;

    this.el = el("div.pane");
    this.el.pane = this;
    this.host = el("div.term");
    this.el.append(this.host);
    acceptDrops(this, app);
    this.host.addEventListener("contextmenu", (e) => {
      // a program that takes the mouse gets it, unless Shift is held
      if (this.term.modes.mouseTrackingMode !== "none" && !e.shiftKey) return;
      e.preventDefault();
      this.menu();
    });

    const mac = app.env.platform === "darwin";
    this.term = new Terminal({
      ...app.termOptions(),
      fontSize: Math.round(app.font.size * app.fontScale * 10) / 10,
      theme: this.theme.term,
      allowTransparency: true, // themes whose wallpaper shows through the terminal
      allowProposedApi: true,
      macOptionIsMeta: true,
      macOptionClickForcesSelection: true,
      drawBoldTextInBrightColors: false,
      smoothScrollDuration: 0,
    });
    this.dark = this.theme.dark;
    this.setTheme();
    this.fit = new FitAddon();
    this.search = new SearchAddon();
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon((e, url) => {
      if (app.settings["link-click"] === "modifier" && !(mac ? e.metaKey : e.ctrlKey) && !e.shiftKey) return;
      app.openLink(url, this.ws, e);
    }));
    this.serializer = new SerializeAddon();
    this.term.loadAddon(this.serializer);
    this.linkFiles();
    const uni = new Unicode11Addon();
    this.term.loadAddon(uni);
    this.term.unicode.activeVersion = "11";

    // old output played back can hold questions to the terminal, answered long ago
    this.term.onData((d) => {
      if (this.replaying) return;
      if (!this.ws.broadcast) return api.write(this.id, d);
      for (const p of panesIn(this.ws.root)) if (p.term) api.write(p.id, d);
    });
    this.term.onBinary((d) => api.write(this.id, d));
    this.term.onBell(() => app.settings["notify-on-bell"] && app.notify(this, "", "Bell"));
    // copy on select, once the selection settles (not for matches the find bar selects)
    this.term.onSelectionChange(() => {
      clearTimeout(this._copyT);
      if (!app.settings["copy-on-select"]) return;
      this._copyT = setTimeout(() => {
        const text = this.term.getSelection();
        if (text && this.hasFocus()) navigator.clipboard.writeText(text);
      }, 150);
    });
    this.term.onTitleChange((t) => {
      this.title = t;
      app.refreshSoon();
    });
    this.marks = new Marks(this.term);
    if (app.settings["inline-images"]) this.term.loadAddon(new ImageAddon({ storageLimit: 64, showPlaceholder: false }));
    this.painted = new Map(); // line -> {text, all: [decoration]}
    this.term.onRender(() => this.paintSoon());
    // whether the theme is dark: asked with CSI ? 996 n, or told on each change (mode 2031)
    const csi = (final, fn) => this.term.parser.registerCsiHandler({ prefix: "?", final }, (params) => fn(params.flat()));
    csi("n", ([what]) => what === 996 && (this.sayScheme(), true));
    for (const [final, on] of [["h", true], ["l", false]]) {
      csi(final, (modes) => {
        if (modes.includes(2031)) this.wantsScheme = on;
        return false;
      });
    }
    // OSC 9;4 progress (ConEmu / Windows Terminal), OSC 9 and 777 notifications
    this.term.parser.registerOscHandler(9, (data) => {
      const m = data.match(/^4;(\d)(?:;(\d+))?/);
      if (m) {
        const state = +m[1];
        this.osc = state ? { state, pct: Math.min(+(m[2] || 0), 100) } : null;
        app.refreshSoon();
        return true;
      }
      if (data && !/^\d+;/.test(data)) app.notify(this, "", data);
      return true;
    });
    this.term.parser.registerOscHandler(777, (data) => {
      const [kind, title, ...body] = data.split(";");
      if (kind === "notify") app.notify(this, title || "", body.join(";") || title || "");
      return true;
    });
    // OSC 99 (kitty): key=value pairs, then text; in parts, by id, until one without d=0
    const parts = new Map();
    this.term.parser.registerOscHandler(99, (data) => {
      const at = data.indexOf(";");
      if (at < 0) return true;
      const meta = Object.fromEntries(data.slice(0, at).split(":").filter(Boolean).map((kv) => [kv.slice(0, 1), kv.slice(2)]));
      const id = meta.i || "";
      const n = parts.get(id) || { title: "", body: "" };
      const what = meta.p || "title";
      if (!Object.hasOwn(n, what)) return true; // buttons, icons, closing: not here
      let text = data.slice(at + 1);
      try {
        if (meta.e === "1") text = new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
      } catch {
        return true;
      }
      n[what] = (n[what] + text).slice(0, 2000);
      if (meta.d === "0") {
        if (parts.size < 20 || parts.has(id)) parts.set(id, n);
        return true;
      }
      parts.delete(id);
      if (n.title || n.body) app.notify(this, n.body ? n.title : "", n.body || n.title);
      return true;
    });
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (mac) {
        if (e.key === "Alt") this.optionSide = e.location;
        this.term.options.macOptionIsMeta = optionIsAlt(app.settings["option-key"], this.optionSide);
      }
      // the app's shortcuts: Cmd on macOS, Ctrl+Shift on Linux
      if (this.fullScreen && app.passKeys.some((k) => pressed(e, k))) return true;
      if (mac ? e.metaKey : e.ctrlKey && e.shiftKey) return false;
      if (app.keys.some((k) => pressed(e, k))) return false;
      // a picture on this computer's clipboard is out of reach for an agent on a server
      if (this.ws.ssh && e.key.toLowerCase() === "v" && e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        pasteImage(this, app).then((had) => had || api.write(this.id, "\x16"));
        return false;
      }
      // Shift+Enter: newline in Claude Code, Codex and friends
      if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        api.write(this.id, "\x1b\r");
        return false;
      }
      return true;
    });
  }

  /** Called once the pane's element is in the document. */
  attach() {
    if (this.opened) return;
    this.opened = true;
    this.term.open(this.host);
    const tell = () => document.activeElement === this.term.textarea && api.fullScreen(this.fullScreen);
    this.term.textarea.addEventListener("focus", () => { this.app.onPaneFocus(this); tell(); });
    this.term.textarea.addEventListener("blur", () => api.fullScreen(false));
    this.term.buffer.onBufferChange(tell);
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      this.term.loadAddon(gl);
    } catch {
      /* no WebGL: the DOM renderer is fine */
    }
    this.ro = new ResizeObserver(() => this.refit());
    this.ro.observe(this.host);
    this.refit();
    if (!this.spawned) {
      this.spawned = true;
      const start = () => api.spawn({ paneId: this.id, ssh: this.ws.ssh, cwd: this.startCwd, run: this.run, claude: this.claude, cols: this.term.cols, rows: this.term.rows });
      if (!this.known) return start();
      // what it showed before, in case its shell is a new one; one still running plays its
      // own back, over a cleared screen
      api.readScreen(this.id).then((text) => {
        if (text) {
          this.replaying = (this.replaying || 0) + 1;
          this.term.write(`${text}\x1b[0m\r\n\x1b[2m── before the restart ──\x1b[0m\r\n`, () => this.replaying--);
          this.before = true;
        }
        start();
      }, start);
    }
  }

  refit() {
    if (!this.opened || !this.host.offsetWidth || !this.host.offsetHeight) return;
    if (this.away) return; // `maeve attach` elsewhere sets the size for now
    const before = `${this.term.cols}x${this.term.rows}`;
    try {
      this.fit.fit();
    } catch {
      return;
    }
    if (`${this.term.cols}x${this.term.rows}` !== before || !this.sentSize) {
      this.sentSize = true;
      api.resize(this.id, this.term.cols, this.term.rows);
    }
  }

  /** Someone uses this terminal with `maeve attach`, at that size; 0: not any more. */
  guest(cols, rows) {
    this.away = cols > 0;
    this.$away?.remove();
    this.$away = null;
    if (!this.away) {
      this.sentSize = false;
      return this.refit();
    }
    this.term.resize(cols, rows);
    this.$away = el("div.away-note", { text: `Also open elsewhere, at ${cols}×${rows}` });
    this.el.append(this.$away);
  }

  /** Keep what it shows on disk, if that changed. Not a full-screen program's picture. */
  saveText() {
    if (!this.opened || this.savedAt === this.lastOutput) return;
    this.savedAt = this.lastOutput;
    api.saveScreen(this.id, this.serializer.serialize({ scrollback: 2000, excludeAltBuffer: true, excludeModes: true }));
  }

  // ---- asleep: Claude has ended, to free its memory; its conversation is on disk
  canSleep() {
    return !!this.term && !this.ws.ssh && !this.asleep && !!this.claude && !this.asking && this.vendors.includes("claude") && this.status.claude?.color === "blue";
  }

  async sleep() {
    if (!this.canSleep()) return false;
    this.asleep = this.claude;
    if (!await api.endAgent(this.id, "claude")) {
      this.asleep = null;
      return false;
    }
    this.drawAsleep();
    this.app.saveSoon();
    return true;
  }

  drawAsleep() {
    this.$asleep?.remove();
    this.$asleep = el("div.asleep", { on: { click: () => this.wake() } }, el("b", { text: "Asleep" }), el("span", { text: "Click or press a key to go on" }));
    this.el.append(this.$asleep);
    this.wakeKey = (e) => {
      if (/^(Shift|Control|Alt|Meta)$/.test(e.key) || !this.hasFocus() || this.app.keys.some((k) => pressed(e, k))) return;
      e.preventDefault();
      e.stopPropagation();
      this.wake();
    };
    window.addEventListener("keydown", this.wakeKey, true);
  }

  wake() {
    const sid = this.asleep;
    this.asleep = null;
    this.$asleep?.remove();
    window.removeEventListener("keydown", this.wakeKey, true);
    if (sid && /^[\w-]+$/.test(sid)) this.input(`\x15claude --resume ${sid}\r`);
    this.app.saveSoon();
    this.focus();
  }

  /** Draw the eye to it. */
  flash() {
    this.el.classList.remove("flash");
    void this.el.offsetWidth; // so that it starts again
    this.el.classList.add("flash");
  }

  /** Files that the text names, as links to the files pane: "src/a.js:12". */
  linkFiles() {
    this.term.registerLinkProvider({
      provideLinks: async (y, done) => {
        const line = this.term.buffer.active.getLine(y - 1);
        const text = line?.translateToString(true) || "";
        const links = [];
        for (const m of text.matchAll(FILE)) {
          if (links.length >= 8) break;
          const r = await api.files("locate", this.cwd(), m[1], this.ws.ssh);
          if (!r.ok) continue;
          // a column isn't an index into the text when there are wide characters before it
          const wide = [...text.slice(0, m.index)].filter((c) => /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u.test(c)).length;
          const x = m.index + wide + 1;
          links.push({
            text: m[0], range: { start: { x, y }, end: { x: x + m[0].length - 1, y } },
            activate: (e) => (this.app.env.platform === "darwin" ? e.metaKey : e.ctrlKey) && this.app.openPath(r.ok, +m[2] || 0, this.ws),
            hover: () => ((this.over = r.ok), this.host.title = `${this.app.env.platform === "darwin" ? "Cmd" : "Ctrl"}+click to open the file`), leave: () => { this.over = null; this.host.title = ""; },
          });
        }
        done(links.length ? links : undefined);
      },
    });
  }

  async menu() {
    const { app, ws, over } = this;
    const picked = this.term.getSelection();
    const id = await api.popupMenu([
      { id: "copy", label: "Copy", enabled: !!picked },
      { id: "copy-one-line", label: "Copy as One Line", enabled: picked.includes("\n") },
      { id: "paste", label: "Paste" },
      ...(over ? [null, { id: "file", label: `Open ${over.split("/").pop()}` }, ...(ws.ssh ? [] : [{ id: "reveal", label: "Show in the File Manager" }]), { id: "path", label: "Copy Its Path" }] : []),
      null,
      { id: "split-right", label: "Split Right" },
      { id: "split-down", label: "Split Down" },
      { id: "zoom-pane", label: "Zoom" },
      null,
      { id: "copy-output", label: "Copy the Last Command's Output", enabled: !!this.marks.last() },
      { id: "clear", label: "Clear" },
      { id: "close-pane", label: "Close Pane" },
    ]);
    if (!id) return;
    if (id === "file") app.openPath(over, 0, ws);
    else if (id === "reveal") api.reveal(over);
    else if (id === "path") navigator.clipboard.writeText(over);
    else {
      ws.focused = this;
      app.command(id);
    }
  }

  /** Whether a full-screen program (vim, less, htop) is in it. */
  get fullScreen() {
    return this.term.buffer.active.type === "alternate";
  }

  paintSoon() {
    if (this.painting || !(this.app.highlights.length || this.painted.size)) return;
    this.painting = setTimeout(() => { this.painting = 0; this.paint(); }, 80);
  }

  /** Colour what the highlights setting says, in the lines that show. */
  paint() {
    const buf = this.term.buffer.active;
    const rules = buf.type === "normal" ? this.app.highlights : [];
    const old = this.painted;
    this.painted = new Map();
    for (let y = buf.viewportY; rules.length && y < buf.viewportY + this.term.rows; y++) {
      const line = buf.getLine(y);
      const text = line?.translateToString(true);
      if (!text) continue;
      const had = old.get(y);
      if (had && had.text === text && had.rules === rules) {
        this.painted.set(y, had);
        old.delete(y);
        continue;
      }
      const all = matches(rules, text).flatMap(([at, n, color]) => {
        const marker = this.term.registerMarker(y - buf.baseY - buf.cursorY);
        const cell = (i) => { // of a letter: wide ones before it take two
          let x = 0;
          for (let k = 0; k < i && x < line.length; x++) k += line.getCell(x).getChars().length || (line.getCell(x).getWidth() ? 1 : 0);
          return x;
        };
        const x = cell(at);
        const hex = GROUP_COLORS[color] || color;
        const d = marker && this.term.registerDecoration({ marker, x, width: Math.max(1, cell(at + n) - x), foregroundColor: hex, layer: "top" });
        if (!d) marker?.dispose();
        return d ? [{ dispose: () => { d.dispose(); marker.dispose(); } }] : [];
      });
      if (all.length) this.painted.set(y, { text, rules, all });
    }
    for (const { all } of old.values()) for (const d of all) d.dispose();
  }

  sayScheme() {
    if (!this.replaying) api.write(this.id, `\x1b[?997;${this.theme.dark ? 1 : 2}n`);
  }

  /** Its workspace's own theme, or the window's. */
  get theme() {
    return this.ws.theme ? getTheme(this.ws.theme) : this.app.theme;
  }

  setTheme(theme = this.theme) {
    const was = this.dark;
    const own = !!this.ws.theme;
    const through = this.app.seeThrough && !own && !theme.fx;
    this.term.options.theme = through ? { ...theme.term, background: "rgba(0, 0, 0, 0)" } : theme.term;
    this.el.style.background = own ? theme.vars["--bg"] : "";
    this.el.style.color = own ? theme.vars["--fg"] : "";
    this.dark = theme.dark;
    if (this.wantsScheme && was !== theme.dark) this.sayScheme();
  }

  applySettings(px) {
    Object.assign(this.term.options, this.app.termOptions());
    this.setFontSize(px);
  }

  setFontSize(px) {
    this.term.options.fontSize = px;
    this.refit();
  }

  focus() {
    this.term.focus();
  }

  hasFocus() {
    return document.activeElement === this.term.textarea;
  }

  cwd() {
    return this.curCwd || this.startCwd;
  }

  /** The question on its live screen (not where the user scrolled to), or null. */
  readQuestion() {
    const buf = this.term.buffer.active;
    return readQuestion(Array.from({ length: this.term.rows }, (_, y) => buf.getLine(buf.baseY + y)?.translateToString(true) || ""));
  }

  /** It got its answer: don't wait for the next look at the screen to say so. */
  answered() {
    this.asking = null;
    const st = this.status.claude;
    if (st?.color === "orange") this.status.claude = { ...st, value: "Running", color: "green", icon: "spinner" };
  }

  output(data, replay) {
    this.lastOutput = Date.now();
    if (replay) {
      this.replaying = (this.replaying || 0) + 1;
      this.term.reset();
      this.term.write(data, () => this.replaying--);
      return;
    }
    if (this.app.settings["keep-last-screen"]) return this.keepScreens(data);
    this.term.write(data);
  }

  /** Write output, but when a program leaves the alternate screen, put its last picture into
   * the scrollback. What follows has to wait until the picture has been taken. */
  keepScreens(data) {
    if (this.held) return void (this.held += data);
    const m = /\x1b\[\?(1049|1047|47)l/.exec(data);
    if (!m) return this.term.write(data);
    const rest = data.slice(m.index + m[0].length);
    this.held = rest || "\x1b[m"; // never empty: that would say nothing is held
    this.term.write(data.slice(0, m.index), () => {
      const alt = this.term.buffer.active.type === "alternate";
      const lines = alt ? this.text().split("\n") : [];
      const now = this.held;
      this.held = null;
      this.term.write(m[0] + (lines.join("").trim() ? `\r\x1b[2m${lines.join("\r\n")}\x1b[0m\r\n` : ""));
      this.keepScreens(now);
    });
  }

  input(data) {
    api.write(this.id, data);
  }

  /** The screen's text and up to n lines of scrollback above it, long lines rejoined. */
  text(n = 0) {
    const buf = this.term.buffer.active;
    const out = [];
    for (let y = Math.max(0, buf.baseY - n); y < buf.baseY + this.term.rows; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const more = buf.getLine(y + 1)?.isWrapped;
      const s = line.translateToString(!more);
      if (line.isWrapped && out.length) out[out.length - 1] += s;
      else out.push(s);
    }
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.join("\n");
  }

  /** The text on screen right now, for the sidebar's hover preview. */
  snapshot(maxLines = 24, maxCols = 100) {
    const buf = this.term.buffer.active;
    const lines = [];
    for (let y = buf.viewportY; y < buf.viewportY + this.term.rows; y++) {
      lines.push((buf.getLine(y)?.translateToString(true) || "").slice(0, maxCols));
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.slice(-maxLines).join("\n");
  }

  /** The word an agent's own spinner shows right now, e.g. Claude Code's "Nucleating…"
   * or Codex's "Working", read off the screen; null when there's none. */
  activity() {
    return agentActivity(this.snapshot(40, 200).split("\n"));
  }

  /** The connection to its server: covers the terminal's foot while there is none. */
  remoteState({ state, error, retryAt }) {
    this.$link?.remove();
    this.$link = null;
    if (state === "connected") return;
    const text = el("span");
    const say = () => {
      const s = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      text.textContent = state === "connecting" ? `Connecting to ${this.ws.ssh}…`
        : state === "failed" ? `Can't connect: ${error}` : `Not connected to ${this.ws.ssh} (${error}). What runs there goes on. Trying again in ${s}s`;
    };
    say();
    this.$link = el("div.link-note", { role: "status" }, state === "connecting" ? el("span.spinner") : null, text,
      state === "connecting" ? null : el("button.set-btn", { text: "Connect now", on: { click: () => api.remoteRetry(this.ws.ssh) } }));
    this.el.append(this.$link);
    if (state === "waiting") {
      const note = this.$link;
      const t = setInterval(() => (note.isConnected ? say() : clearInterval(t)), 1000);
    }
  }

  /** Its shell is up; resumed: it was running all along, while Maeve was closed. */
  started({ resumed }) {
    if (!resumed) this.asleep = null; // the new shell starts it again
    else if (this.asleep) this.drawAsleep();
    if (resumed && this.savedStatus) this.status = { ...this.savedStatus, ...this.status };
    this.savedStatus = null;
  }

  hangup() {
    api.hangup(this.id);
  }

  dispose() {
    this.ro?.disconnect();
    this.term.dispose();
  }
}

