// One terminal: an xterm.js view on a PTY that lives in the main process.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SearchAddon } from "@xterm/addon-search";
import { el, newId } from "./util.js";
import { acceptDrops } from "./drop.js";
import { agentActivity } from "../shared/activity.js";

const api = window.maeve;

export class Pane {
  constructor(ws, { id, cwd, run, claude }, app) {
    this.ws = ws;
    this.app = app;
    this.id = /^[0-9a-f]{12}$/.test(id || "") ? id : newId();
    this.startCwd = cwd || app.env.home;
    this.curCwd = this.startCwd;
    this.run = run || null;
    this.claude = claude || null; // Claude Code session id, for restore
    this.status = {}; // key -> {value, icon, color, priority, owner}
    this.osc = null; // {state, pct} from OSC 9;4
    this.fg = null;
    this.procs = [];
    this.vendors = [];
    this.unreadAt = 0;
    this.title = "";
    this.spawned = false;

    this.el = el("div.pane");
    this.el.pane = this;
    this.host = el("div.term");
    this.el.append(this.host);
    acceptDrops(this, app);

    const mac = app.env.platform === "darwin";
    this.term = new Terminal({
      ...app.termOptions(),
      fontSize: Math.round(app.font.size * app.fontScale * 10) / 10,
      theme: app.theme.term,
      allowTransparency: true, // themes whose wallpaper shows through the terminal
      allowProposedApi: true,
      macOptionIsMeta: true,
      macOptionClickForcesSelection: true,
      drawBoldTextInBrightColors: false,
      smoothScrollDuration: 0,
    });
    this.fit = new FitAddon();
    this.search = new SearchAddon();
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon((_e, url) => api.openExternal(url)));
    const uni = new Unicode11Addon();
    this.term.loadAddon(uni);
    this.term.unicode.activeVersion = "11";

    this.term.onData((d) => api.write(this.id, d));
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
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      // the app's shortcuts: Cmd on macOS, Ctrl+Shift on Linux
      if (mac ? e.metaKey : e.ctrlKey && e.shiftKey) return false;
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
    this.term.textarea.addEventListener("focus", () => this.app.onPaneFocus(this));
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
      api.spawn({ paneId: this.id, cwd: this.startCwd, run: this.run, cols: this.term.cols, rows: this.term.rows });
    }
  }

  refit() {
    if (!this.opened || !this.host.offsetWidth || !this.host.offsetHeight) return;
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

  hangup() {
    api.hangup(this.id);
  }

  dispose() {
    this.ro?.disconnect();
    this.term.dispose();
  }
}

