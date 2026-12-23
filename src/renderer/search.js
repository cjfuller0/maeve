// Search everywhere: the text of every terminal in this window, and past conversations with
// agents, which it opens again.
import { el, ago } from "./util.js";
import { vendorIcon } from "./vendors.js";

const api = window.maeve;
const PER_PANE = 4;

/** Lines of a terminal with the words, the latest first: [{pane, line}]. */
export function linesWith(text, query, max = PER_PANE) {
  const q = query.toLowerCase();
  const out = [];
  const all = text.split("\n");
  for (let i = all.length - 1; i >= 0 && out.length < max; i--) {
    if (all[i].toLowerCase().includes(q) && !out.includes(all[i].trim())) out.push(all[i].trim());
  }
  return out;
}

export class SearchPanel {
  constructor(app) {
    this.app = app;
  }

  open() {
    if (this.root) return this.close(true);
    this.$input = el("input.dlg-input", { type: "text", spellcheck: "false", placeholder: "Search terminals and past conversations", "aria-label": "Search everywhere", role: "combobox", "aria-expanded": "true" });
    this.$list = el("div.pal-list", { role: "listbox" });
    this.root = el("div.dlg-back.pal-back", { on: { pointerdown: (e) => e.target === this.root && this.close(true) } }, el("div.dlg.pal.wide", { role: "dialog", "aria-label": "Search everywhere" }, this.$input, this.$list));
    this.$input.addEventListener("input", () => { clearTimeout(this.t); this.t = setTimeout(() => this.search(), 150); });
    this.$input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      const n = this.hits.length;
      if (e.key === "Escape") this.close(true);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.at = n ? (this.at + (e.key === "ArrowDown" ? 1 : n - 1)) % n : 0;
        this.draw();
      } else if (e.key === "Enter" && !e.isComposing) this.pick(this.hits[this.at]);
    });
    document.body.append(this.root);
    this.hits = [];
    this.search();
    this.$input.focus();
  }

  async search() {
    const q = this.$input.value.trim();
    const { root, app } = this;
    this.at = 0;
    const here = q.length < 2 ? [] : [...app.panesById.values()].filter((p) => p.term).flatMap((pane) => linesWith(pane.text(Infinity), q).map((line) => ({ pane, line, q })));
    this.hits = here;
    this.busy = true;
    this.draw();
    const turn = (this.turn = (this.turn || 0) + 1);
    const past = q.length === 1 ? [] : await api.pastConversations(q);
    if (this.root !== root || turn !== this.turn) return;
    this.busy = false;
    this.hits = [...here, ...past.map((past) => ({ past, pane: [...app.panesById.values()].find((p) => (past.vendor === "claude" ? p.claude : p.codex) === past.id) }))];
    this.draw();
  }

  draw() {
    let part = null;
    const rows = this.hits.flatMap((h, i) => {
      const name = h.past ? "Conversations" : "Terminals";
      const head = name === part ? [] : [el("div.pal-head", { text: name })];
      part = name;
      const on = { click: () => this.pick(h) };
      const props = { role: "option", "aria-selected": String(i === this.at), tabindex: "-1", on };
      const cls = `button.pal-item${i === this.at ? ".on" : ""}`;
      if (!h.past) return [...head, el(cls, props, el("span.pal-name.code", { text: h.line, title: h.line }), el("span.pal-hint", { text: h.pane.ws.displayName() }))];
      const { past } = h;
      return [...head, el(cls, props, vendorIcon(past.vendor, 12), el("span.pal-name", { text: past.title, title: past.title }),
        el("span.pal-hint", { text: `${h.pane ? "open now" : ago(past.t)} · ${past.cwd.replace(this.app.env.home, "~")}`, title: past.cwd }))];
    });
    this.$list.replaceChildren(...rows, ...(this.busy ? [el("div.notes-empty", { text: "Looking through past conversations…" })] : rows.length ? [] : [el("div.notes-empty", { text: "Nothing found" })]));
    this.$list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }

  async pick(h) {
    if (!h) return;
    const { app } = this;
    this.close(false);
    if (h.pane) {
      app.focusPane(h.pane);
      if (!h.past) {
        app.lastFind = h.q;
        h.pane.search.findPrevious(h.q);
      }
      return;
    }
    const { vendor, id, cwd } = h.past;
    const run = await api.resumeCommand({ [vendor]: id });
    if (run) app.newWorkspace({ cwd, run, ssh: null });
  }

  close(refocus) {
    clearTimeout(this.t);
    this.root?.remove();
    this.root = null;
    if (refocus) this.app.refocus();
  }
}
