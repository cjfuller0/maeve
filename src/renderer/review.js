// The review pane: what changed in the repository, as it changes. A click on a line writes
// a comment; the comments go to the agent in the workspace as one prompt.
import { el, newId, basename, ago } from "./util.js";
import { parseDiff, reviewMessage, opinionMessage } from "../shared/diff.js";
import { paneState } from "./control.js";
import { reply } from "./alerts.js";
import { ask } from "./dialog.js";

const api = window.maeve;
const MANY = 1500; // lines; a larger file starts folded

export class ReviewPane {
  constructor(ws, { id, dir, since = "commit" }, app) {
    Object.assign(this, {
      kind: "review", ws, app, id: /^[0-9a-f]{12}$/.test(id || "") ? id : newId(), dir, since,
      status: {}, procs: [], vendors: [], unreadAt: 0, title: "Changes", url: "", osc: null, fg: null, asking: null, claude: null, lastOutput: 0,
    });
    this.comments = new Map(); // key -> {path, line, code, gone, text}
    this.left = new Set(); // paths that stay out of the commit
    this.folded = new Map(); // path -> folded or not, once chosen
    this.$since = el("select.set-input", { "aria-label": "Compare with", on: { change: (e) => { this.since = e.target.value; this.last = null; this.load(); } } },
      el("option", { value: "commit", text: "Not committed" }), el("option", { value: "branch", text: "Whole branch" }), el("option", { value: "log", text: "History" }));
    this.$sum = el("span.rv-sum");
    this.$pull = el("button.set-btn", { hidden: true, title: "Pull, if that only means catching up", on: { click: () => this.sync("pull") } });
    this.$push = el("button.set-btn", { hidden: true, on: { click: () => this.sync("push") } });
    this.$commit = el("button.set-btn", { text: "Commit…", on: { click: () => this.commit() } });
    this.$send = el("button.set-btn.dlg-ok", { on: { click: () => this.send() } });
    this.$ask = el("button.set-btn", { text: "Second Opinion", title: "Have another vendor's agent review the changes", on: { click: () => app.secondOpinion(ws, { dir: this.root || this.dir }).catch(() => {}) } });
    this.$opinion = el("div.rv-opinion", { hidden: true, role: "region", "aria-label": "Second opinion" });
    this.$since.value = since;
    this.$body = el("div.rv-body", { tabindex: "0", role: "region", "aria-label": "Changes", on: { focusin: () => app.onPaneFocus(this) } });
    this.el = el("div.pane.browser.review",
      el("div.br-bar", this.$since, this.$sum, this.$pull, this.$push, this.$commit, this.$ask, this.$send, el("button.tool.br-btn", { text: "✕", title: "Close", "aria-label": "Close", on: { click: () => this.hangup() } })),
      this.$opinion, this.$body);
    this.el.pane = this;
    this.drawSend();
    this.drawOpinion();
  }

  attach() {
    if (this.timer) return;
    this.timer = setInterval(() => this.el.offsetWidth && !document.hidden && this.load(), 2000);
    this.load();
  }

  async load() {
    if (this.loading) return;
    this.loading = true;
    const { since } = this;
    const { ssh } = this.ws;
    const r = since === "log" ? await api.gitHistory(this.dir, ssh) : since.startsWith("@") ? await api.gitShow(this.dir, since.slice(1), ssh) : await api.changes(this.dir, since, ssh);
    this.loading = false;
    if (since !== this.since) return this.load();
    const seen = JSON.stringify(r);
    if (seen === this.last || this.$body.querySelector(".rv-write")) return; // not under someone writing
    this.last = seen;
    this.lastOutput = Date.now();
    this.error = r.error;
    this.log = since === "log" ? r.ok : null;
    this.message = r.ok?.message;
    if (r.ok?.at) this.at = r.ok.at;
    this.files = r.error || this.log ? [] : parseDiff(r.ok.text);
    this.more = r.ok?.more || 0;
    if (r.ok?.root) this.root = r.ok.root;
    this.against = r.ok?.against;
    this.draw();
  }

  draw() {
    const top = this.$body.scrollTop;
    const { at } = this;
    this.$pull.hidden = !at?.behind;
    this.$pull.textContent = `Pull ${at?.behind}`;
    this.$push.hidden = !at?.name || (at.tracks && !at.ahead);
    this.$push.textContent = at?.tracks ? `Push ${at.ahead}` : "Publish branch";
    if (this.log) return this.drawLog(top);
    const add = this.files.reduce((n, f) => n + f.added, 0);
    const del = this.files.reduce((n, f) => n + f.removed, 0);
    this.$sum.replaceChildren(`${this.files.length} file${this.files.length === 1 ? "" : "s"} `, el("span.rv-plus", { text: `+${add}` }), " ", el("span.rv-minus", { text: `−${del}` }),
      this.against ? ` since ${this.against}` : "");
    this.url = `${this.files.length} file${this.files.length === 1 ? "" : "s"} +${add} −${del}`;
    this.$body.replaceChildren(...(this.message ? [el("div.rv-message", el("button.set-btn", { text: "‹ History", on: { click: () => this.look("log") } }), ` ${this.message}`)] : []), ...this.files.map((f) => this.file(f)),
      ...(this.more ? [el("div.notes-empty", { text: `and ${this.more} more new files` })] : []),
      ...(this.error ? [el("div.notes-empty", { text: this.error })] : !this.files.length ? [el("div.notes-empty", { text: "No changes" })] : []));
    this.$body.scrollTop = top;
    this.drawSend();
  }

  look(since) {
    this.since = since;
    if (!since.startsWith("@")) this.$since.value = since;
    this.last = null;
    this.$body.scrollTop = 0;
    this.load();
  }

  drawLog(top) {
    this.$sum.textContent = "";
    this.url = "history";
    this.$body.replaceChildren(...this.log.map((c) => el("button.rv-log", { title: c.hash, on: { click: () => this.look(`@${c.hash}`) } },
      el("code", { text: c.hash.slice(0, 7) }), el("span.rv-subject", { text: c.subject }), el("span.rv-when", { text: `${c.pushed === false ? "not pushed · " : ""}${c.who} · ${ago(c.t)}` }))),
    ...(this.log.length ? [] : [el("div.notes-empty", { text: "No commits yet" })]));
    this.$body.scrollTop = top;
    this.drawSend();
  }

  async sync(how) {
    this.$sum.textContent = how === "pull" ? "Pulling…" : "Pushing…";
    const r = await api.gitSync(this.dir, how, this.ws.ssh);
    this.last = null;
    await this.load();
    this.$sum.textContent = r.error || (how === "pull" ? "Pulled" : "Pushed");
  }

  async discard(f) {
    const fresh = f.status === "new" || f.status === "renamed";
    const yes = await ask({ title: `Discard the changes to ${basename(f.path)}?`, text: fresh ? `${f.path} goes to the trash${f.from ? `, and ${f.from} is back` : ""}.` : `${f.path} becomes what it is in the last commit. This can't be undone.`, ok: "Discard" });
    if (!yes) return;
    const r = await api.gitDiscard(this.dir, { path: f.path, from: f.from, status: f.status }, this.ws.ssh);
    this.last = null;
    await this.load();
    if (r.error) this.$sum.textContent = r.error;
  }

  /** The files that go into the commit. */
  chosen() {
    return this.files.filter((f) => !this.left.has(f.path));
  }

  file(f) {
    const open = this.since === "commit";
    const act = (text, title, fn) => el("button.rv-act", { text, title, on: { click: (e) => { e.preventDefault(); fn(); } } });
    const lines = f.hunks.reduce((n, h) => n + h.lines.length, 0);
    const folded = this.folded.get(f.path) ?? lines > MANY;
    const box = el("details.rv-file", { open: !folded, on: { toggle: () => { this.folded.set(f.path, !box.open); if (box.open) fill(); } } },
      el("summary.rv-name", open ? el("input.rv-pick", { type: "checkbox", checked: !this.left.has(f.path), title: "In the commit", "aria-label": `${f.path}: in the commit`, on: {
        click: (e) => e.stopPropagation(),
        change: (e) => { if (e.target.checked) this.left.delete(f.path); else this.left.add(f.path); this.drawSend(); },
      } }) : null, el("span", { text: f.from ? `${f.from} → ${f.path}` : f.path }), f.status === "changed" ? null : el("span.rv-status", { text: f.status }),
        el("span.rv-plus", { text: `+${f.added}` }), el("span.rv-minus", { text: `−${f.removed}` }),
        f.status === "deleted" ? null : act("Open", "Open the file", () => this.app.openFile(`${this.root || this.dir}/${f.path}`, f.hunks[0]?.lines.find((l) => l.kind !== "same")?.now || 1)),
        open ? act("Discard", "Undo the changes to this file", () => this.discard(f)) : null));
    let full = false;
    const fill = () => {
      if (full) return;
      full = true;
      if (f.binary) box.append(el("div.notes-empty", { text: "Not text" }));
      for (const h of f.hunks) box.append(el("div.rv-hunk", { text: h.head || "⋯" }), ...h.lines.map((l) => this.line(f, l)));
    };
    if (!folded) fill();
    return box;
  }

  line(f, l) {
    const key = `${f.path}\0${l.kind === "del" ? `-${l.old}` : l.now}\0${l.text}`;
    const row = el(`div.rv-line.${l.kind}`, { title: "Click to comment", on: { click: () => !String(getSelection()) && this.write(row, key, f, l) } },
      el("span.rv-no", { text: String(l.now ?? l.old) }), el("span.rv-code", { text: l.text || " " }));
    const c = this.comments.get(key);
    if (!c) return row;
    const group = el("div", row, el("div.rv-comment", { text: c.text, title: "Click to change", on: { click: () => this.write(row, key, f, l) } }));
    return group;
  }

  write(row, key, f, l) {
    this.$body.querySelector(".rv-write")?.remove();
    const had = this.comments.get(key)?.text || "";
    const done = (save) => {
      if (!box.isConnected) return;
      const text = area.value.trim();
      box.remove();
      if (save && text) this.comments.set(key, { path: f.path, line: l.now ?? l.old, code: l.text, gone: l.kind === "del", text });
      else if (save) this.comments.delete(key);
      this.draw();
      this.$body.focus({ preventScroll: true });
    };
    const area = el("textarea", {
      rows: "2", placeholder: "What should change here?", "aria-label": `Comment on line ${l.now ?? l.old}`, spellcheck: "false",
      on: {
        keydown: (e) => {
          e.stopPropagation();
          if (e.key === "Escape") done(false);
          else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); done(true); }
        },
      },
    });
    area.value = had;
    const box = el("div.rv-write", area, el("div.dlg-foot",
      had ? el("button.set-btn", { text: "Delete", on: { click: () => { area.value = ""; done(true); } } }) : null,
      el("button.set-btn", { text: "Cancel", on: { click: () => done(false) } }), el("button.set-btn.dlg-ok", { text: "Comment", on: { click: () => done(true) } })));
    row.after(box);
    area.focus();
  }

  async commit() {
    const files = this.chosen();
    const n = files.length;
    const all = n === this.files.length;
    const message = await ask({ title: `Commit ${n} file${n === 1 ? "" : "s"}`, text: all ? "Everything that isn't committed yet, new files too." : "Only the ticked files; the rest stays as it is.", input: true, placeholder: "Message", ok: "Commit", also: "Commit and push" });
    if (!message) return;
    const push = message.also === true;
    this.$sum.textContent = push ? "Committing and pushing…" : "Committing…";
    const r = await api.commit(this.dir, push ? message.value : message, push, this.ws.ssh, all ? null : files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path])));
    this.last = null;
    await this.load();
    if (r.error) this.$sum.textContent = r.error;
    else this.$sum.textContent = r.ok.pushed ? "Committed and pushed" : "Committed";
  }

  /** What another vendor's agent said about the changes. */
  drawOpinion() {
    const op = this.ws.opinion;
    this.$ask.hidden = op?.state === "running";
    this.$opinion.hidden = !op;
    if (!op) return this.$opinion.replaceChildren();
    const btn = (text, fn, main) => el(`button.set-btn${main ? ".dlg-ok" : ""}`, { text, on: { click: fn } });
    const to = op.author && this.app.panesById.has(op.author.id) ? op.author : this.agent();
    const head = op.state === "running" ? `${op.name} is reviewing the changes. This can take a few minutes.` : op.state === "failed" ? `${op.name} couldn't review the changes: ${op.text}` : `${op.name}'s review`;
    this.$opinion.replaceChildren(el("div.rv-ophead", op.state === "running" ? el("span.spinner") : null, el("b", { text: head }),
      op.state === "done" && to ? btn(`Send to ${this.app.agentName(to)}`, () => this.sendOpinion(op, to), true) : null,
      btn(op.state === "running" ? "Stop" : "Dismiss", () => this.app.stopOpinion(this.ws))), ...(op.state === "done" ? [el("pre.rv-optext", { tabindex: "0", text: op.text })] : []));
  }

  sendOpinion(op, p) {
    if (p.asking || paneState(p) !== "idle") {
      this.$sum.textContent = `${this.app.agentName(p)} is busy: send it when it is done`;
      return;
    }
    reply(p, opinionMessage(op.name, op.text));
    this.app.stopOpinion(this.ws);
    this.app.focusPane(p);
  }

  agent() {
    return this.ws.panes.find((p) => p.vendors.length);
  }

  drawSend() {
    this.$commit.hidden = this.since !== "commit" || !this.files?.length || !this.chosen().length;
    const n = this.comments.size;
    this.$send.hidden = !n;
    this.$send.textContent = `Send ${n} comment${n === 1 ? "" : "s"}`;
    this.$send.title = "To the agent in this workspace";
  }

  send() {
    const p = this.agent();
    if (!p) {
      this.$sum.textContent = "No agent is running in this workspace";
      return;
    }
    if (p.asking) {
      this.$sum.textContent = "The agent is waiting for an answer first";
      return;
    }
    reply(p, reviewMessage([...this.comments.values()]));
    this.comments.clear();
    this.draw();
    this.app.focusPane(p);
  }

  cwd() { return this.dir; }
  focus() { this.$body.focus({ preventScroll: true }); }
  hasFocus() { return this.el.contains(document.activeElement); }
  snapshot() { return `Changes in ${basename(this.dir)}: ${this.url}`; }
  text() { return this.files?.map((f) => `${f.path} +${f.added} -${f.removed}`).join("\n") || ""; }
  serialize() { return { id: this.id, review: this.dir }; }
  hangup() { this.ws.closePane(this); }
  dispose() { clearInterval(this.timer); }

  // a terminal has these
  refit() {}
  applySettings() {}
  setFontSize() {}
  started() {}
  activity() { return null; }
}
