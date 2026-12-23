// Notes: a page of plain text that belongs to a workspace, beside its terminals. The text is
// the workspace's (ws.notes), so it stays when the pane closes.
import { el, newId } from "./util.js";

export class NotesPane {
  constructor(ws, { id }, app) {
    Object.assign(this, {
      kind: "notes", ws, app, id: /^[0-9a-f]{12}$/.test(id || "") ? id : newId(),
      status: {}, procs: [], vendors: [], unreadAt: 0, title: "Notes", url: "", osc: null, fg: null, asking: null, claude: null, lastOutput: 0,
    });
    this.$text = el("textarea.nt-text", {
      placeholder: "Notes for this workspace. Agents can add to them: maeve note \"text\"", "aria-label": "Notes", spellcheck: "false",
      on: { input: () => { ws.notes = this.$text.value; app.saveSoon(); }, focus: () => app.onPaneFocus(this) },
    });
    this.el = el("div.pane.browser.notes",
      el("div.br-bar", el("span.fl-name", { text: "Notes" }), el("button.tool.br-btn", { text: "✕", title: "Close", "aria-label": "Close", on: { click: () => this.hangup() } })), this.$text);
    this.el.pane = this;
  }

  /** From ws.notes, which was changed elsewhere. */
  show() { this.$text.value = this.ws.notes || ""; }
  attach() { this.show(); }
  cwd() { return this.ws.panes.find((p) => p.term)?.cwd() || this.app.env.home; }
  focus() { this.$text.focus(); }
  hasFocus() { return this.el.contains(document.activeElement); }
  snapshot() { return this.$text.value; }
  text() { return this.$text.value; }
  serialize() { return { id: this.id, notes: true }; }
  hangup() { this.ws.closePane(this); }
  dispose() {}

  // a terminal has these
  refit() {}
  applySettings() {}
  setFontSize() {}
  started() {}
  activity() { return null; }
}
