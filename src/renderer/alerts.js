// The notifications panel: first the agents that are waiting for an answer, with their
// question and its choices, then what else happened. Answering here presses the keys in
// the agent's terminal, without going there.
import { el, ago } from "./util.js";
import { vendorIcon } from "./vendors.js";
import { sameQuestion } from "../shared/question.js";
import { paneState } from "./control.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Choose option i of the question a pane shows, if it still is the one that was read. */
export async function choose(pane, question, i) {
  const now = pane.readQuestion();
  if (!sameQuestion(now, question)) return false;
  // arrows and Enter: not every agent takes a number
  const step = i > now.selected ? "\x1b[B" : "\x1b[A";
  for (let n = Math.abs(i - now.selected); n > 0; n--) {
    pane.input(step);
    await sleep(40);
  }
  for (let n = 0; n < 20; n++) {
    await sleep(50);
    const q = pane.readQuestion();
    if (!sameQuestion(q, question)) return false;
    if (q.selected !== i) continue;
    pane.input("\r");
    pane.sentAt = Date.now();
    pane.answered();
    return true;
  }
  return false; // the pointer didn't get there: press nothing
}

/** Send a prompt to an agent that is waiting for one. */
export async function reply(pane, text) {
  pane.sentAt = Date.now();
  pane.term.paste(text);
  await sleep(150);
  pane.input("\r");
}

export class AlertsPanel {
  constructor(app, root) {
    this.app = app;
    this.root = root;
    this.seen = "";
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.close();
        app.refocus();
      }
    });
  }

  get isOpen() {
    return this.root.classList.contains("open");
  }

  open() {
    this.root.classList.add("open");
    this.seen = "";
    this.fill();
    (this.root.querySelector(".ask-option, .note-reply") || this.root.querySelector("button"))?.focus();
  }

  close() {
    this.root.classList.remove("open");
  }

  /** Panes whose agent asks something, longest waiting first. */
  asking() {
    return [...this.app.panesById.values()].filter((p) => p.asking && !p.ws.muted).sort((a, b) => a.asking.t - b.asking.t);
  }

  /** Redraw if there is something new, but never under someone typing. */
  fill() {
    const { app } = this;
    const asking = this.asking();
    const notes = app.notes.filter((n) => !n.pane.asking || n.t < n.pane.asking.t - 2000).slice(0, 60);
    const latest = new Map();
    for (const n of notes) if (!latest.has(n.pane)) latest.set(n.pane, n);
    const canReply = (n) => latest.get(n.pane) === n && n.pane.vendors.length > 0 && paneState(n.pane) === "idle";
    const seen = JSON.stringify([asking.map((p) => [p.id, p.asking, p.ws.displayName()]), notes.map((n) => [n.pane.id, n.t, n.read, n.body, ago(n.t), canReply(n)])]);
    if (seen === this.seen) return;
    const a = document.activeElement;
    if (this.root.contains(a) && a.tagName === "INPUT" && a.value) return;
    this.seen = seen;
    const at = this.root.contains(a) ? a.dataset.at : null;
    const head = el("div.notes-head",
      el("span", { text: "Notifications" }),
      el("button.link", { text: "Mark all read", on: { click: () => { app.notes.forEach((n) => !n.read && app.markRead(n.pane)); this.fill(); } } }),
      el("button.link", { text: "Clear", on: { click: () => { app.notes = []; app.refresh(); this.fill(); } } }));
    const list = el("div.notes-list", asking.map((p) => this.askCard(p)), notes.map((n) => this.noteRow(n, canReply(n))));
    if (!asking.length && !notes.length) list.append(el("div.notes-empty", { text: "Nothing yet. Agents that need you show up here." }));
    const top = this.root.scrollTop;
    this.root.replaceChildren(head, list);
    this.root.scrollTop = top;
    if (at) [...this.root.querySelectorAll("[data-at]")].find((x) => x.dataset.at === at)?.focus();
  }

  goTo(pane) {
    this.close();
    this.app.focusPane(pane);
  }

  where(pane, extra) {
    const v = pane.vendors[0];
    return el("div.note-meta", v ? vendorIcon(v, 11) : null, el("span", { text: `${pane.ws.displayName()}${v ? ` · ${this.app.agentName(pane)}` : ""}${extra}` }));
  }

  askCard(pane) {
    const { question: q, text, t } = pane.asking;
    const open = (label) => el("button.ask-open", { text: label, on: { click: () => this.goTo(pane) } });
    const card = el("div.ask", { role: "group", "aria-label": `${pane.ws.displayName()} needs an answer` },
      this.where(pane, ` · waiting ${ago(t).replace(" ago", "").replace("just now", "")}`),
      el("pre.ask-text", { text: q?.text || text }));
    if (!q || q.multi) {
      card.append(el("div.ask-foot", open("Answer in the terminal")));
      return card;
    }
    q.options.forEach((o, i) => card.append(el("button.ask-option", {
      "data-at": `${pane.id}:${i}`,
      on: {
        click: async (e) => {
          if (o.own) return this.goTo(pane);
          const btn = e.currentTarget;
          card.querySelectorAll("button").forEach((b) => (b.disabled = true));
          if (await choose(pane, q, i)) return this.app.refresh();
          btn.after(el("div.ask-changed", { role: "alert", text: "It moved on before this was chosen. Nothing was confirmed; check the terminal." }));
          this.seen = "";
        },
      },
    }, el("b", { text: String(i + 1) }), el("span", { text: o.own ? `${o.label} (in the terminal)` : o.label }))));
    card.append(el("div.ask-foot", open("Show terminal")));
    card.addEventListener("keydown", (e) => {
      if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) card.querySelectorAll(".ask-option")[+e.key - 1]?.click();
    });
    return card;
  }

  noteRow(n, canReply) {
    const row = el("div.note-wrap", el("button.note", { "data-at": `${n.pane.id}:${n.t}`, on: { click: () => this.goTo(n.pane) } },
      this.where(n.pane, `${n.title && !n.pane.vendors.length ? ` · ${n.title}` : ""} · ${ago(n.t)}`),
      el(`div.note-body${n.read ? "" : ".unread"}`, { text: n.body })));
    if (canReply) {
      row.append(el("input.note-reply", {
        placeholder: "Reply…", "aria-label": `Reply to ${n.pane.ws.displayName()}`, spellcheck: "false", "data-at": `${n.pane.id}:reply`,
        on: {
          keydown: (e) => {
            const text = e.target.value.trim();
            if (e.key !== "Enter" || e.isComposing || !text) return;
            e.target.value = "";
            reply(n.pane, text);
            this.app.markRead(n.pane);
            this.fill();
          },
        },
      }));
    }
    return row;
  }
}
