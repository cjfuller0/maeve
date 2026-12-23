// The command palette: every command, workspace and custom command, found by typing.
import { el } from "./util.js";
import { COMMANDS, shortcuts } from "../shared/keys.js";

const api = window.maeve;

/** How well text matches what was typed: every word in it, best at the start of a word; or
 * its letters in order. 0: not at all. */
export function score(text, query) {
  const t = text.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  let sum = 0;
  for (const w of words) {
    const i = t.indexOf(w);
    if (i < 0) {
      sum = 0;
      break;
    }
    sum += i === 0 ? 100 : /[\s:/._-]/.test(t[i - 1]) ? 60 : 30;
  }
  if (sum) return sum / words.length - Math.min(20, t.length / 10);
  let at = -1;
  for (const c of words.join("")) if ((at = t.indexOf(c, at + 1)) < 0) return 0;
  return 5 - Math.min(4, t.length / 25);
}

export class Palette {
  constructor(app) {
    this.app = app;
  }

  async open() {
    if (this.root) return this.close();
    const { app } = this;
    const keys = shortcuts(app.env.platform === "darwin", app.settings.shortcuts);
    const ws = app.cur;
    const items = [
      ...app.allWs().map((w) => ({ name: w.displayName(), hint: "workspace", go: () => app.select(w) })),
      ...Object.entries(COMMANDS).filter(([c]) => c !== "command-palette").map(([c, [name]]) => ({ name: name.replace("…", ""), hint: keys[c] || "", go: () => api.runCommand(c) })),
    ];
    this.$input = el("input.dlg-input", { type: "text", spellcheck: "false", placeholder: "A command or workspace", "aria-label": "Command", role: "combobox", "aria-expanded": "true" });
    this.$list = el("div.pal-list", { role: "listbox" });
    this.root = el("div.dlg-back.pal-back", { on: { pointerdown: (e) => e.target === this.root && this.close(true) } }, el("div.dlg.pal", { role: "dialog", "aria-label": "Command palette" }, this.$input, this.$list));
    this.$input.addEventListener("input", () => { this.at = 0; this.draw(items); });
    this.$input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      const n = this.shown.length;
      if (e.key === "Escape") this.close(true);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.at = n ? (this.at + (e.key === "ArrowDown" ? 1 : n - 1)) % n : 0;
        this.draw(items);
      } else if (e.key === "Enter" && !e.isComposing) this.pick(this.shown[this.at]);
    });
    document.body.append(this.root);
    this.at = 0;
    this.draw(items);
    this.$input.focus();
    const root = this.root;
    const own = await api.customCommands(ws?.ssh ? null : ws?.focused?.cwd());
    if (this.root !== root) return;
    const [saved, tmux] = await Promise.all([api.layouts(ws?.focused?.cwd()), api.tmuxSessions(ws?.ssh || null)]);
    if (this.root !== root) return;
    items.push(...[...(app.archived || [])].reverse().map((a) => ({ name: `Open archived: ${a.name}`, hint: new Date(a.t).toLocaleDateString(), go: () => app.unarchive(a) })));
    const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
    items.push(
      ...saved.map((l) => ({ name: `Open layout: ${l.name}`, hint: l.from === "yours" ? "layout" : l.from, go: () => app.openLayout(l.name, { ssh: ws?.ssh }).catch((e) => app.notify(ws.focused, "", e.message)) })),
      ...tmux.map((t) => ({ name: `Attach tmux session: ${t.name}`, hint: `${t.windows} window${t.windows === 1 ? "" : "s"}${t.attached ? ", attached" : ""}`, go: () => ws.newTab({ run: `TMUX= tmux attach -t ${q(`=${t.name}`)}` }) })),
    );
    // the command itself shows: a project's file is not the user's own
    items.unshift(...own.map((c) => ({ name: c.name, hint: c.run, from: c.from, go: () => ws.newTab({ run: c.run }) })));
    this.draw(items);
  }

  draw(items) {
    const q = this.$input.value;
    this.shown = items.map((it, i) => ({ it, i, s: score(it.name, q) || (it.from ? score(it.hint, q) / 2 : 0) })).filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 60).map((x) => x.it);
    if (!q) this.shown.sort((a, b) => items.indexOf(a) - items.indexOf(b));
    this.$list.replaceChildren(...this.shown.map((it, i) => el(`button.pal-item${i === this.at ? ".on" : ""}`, { role: "option", "aria-selected": String(i === this.at), tabindex: "-1", on: { click: () => this.pick(it) } },
      el("span.pal-name", { text: it.name }), it.from ? el("span.rv-status", { text: it.from }) : null, el(`span.pal-hint${it.from ? ".cmd" : ""}`, { text: it.hint, title: it.hint }))),
    ...(this.shown.length ? [] : [el("div.notes-empty", { text: "Nothing matches" })]));
    this.$list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }

  pick(it) {
    if (!it) return;
    this.close(true);
    it.go();
  }

  close(refocus) {
    this.root?.remove();
    this.root = null;
    if (refocus) this.app.refocus();
  }
}
