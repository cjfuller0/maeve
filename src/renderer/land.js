// The "Ready to Land" pane: every branch that agents work on here, whether it can go into the
// main one, what is in its way, and which to merge first.
import { el, newId } from "./util.js";
import { vendorIcon } from "./vendors.js";
import { ask } from "./dialog.js";
import { reply } from "./alerts.js";
import { paneState } from "./control.js";
import { inOrder, names, resolveMessage } from "../shared/land.js";

const api = window.maeve;

const ciOf = (b) => b.panes.map((p) => p.git?.ci).find(Boolean) || null;

/** The branches of all workspaces, in order: [{id, repo, branch, verdict, ws, panes, ...}]. */
export async function landing(app) {
  // where the agents are; without one, where the workspace is
  const spots = app.allWs().flatMap((ws) => {
    const agents = ws.panes.filter((p) => p.vendors.length);
    const by = new Map();
    for (const p of agents.length ? agents : [ws.focused].filter((p) => p && (p.term || p.kind === "review"))) by.set(p.cwd(), [...(by.get(p.cwd()) || []), p]);
    return [...by].filter(([dir]) => dir).map(([dir, panes]) => ({ ws, dir, panes, host: ws.ssh || null }));
  });
  const found = await api.landLook(spots.map(({ dir, host }) => ({ dir, host })));
  const all = new Map(); // one row for each checked out branch, however many terminals are in it
  const idOf = (i) => `${spots[i].host || ""}\0${found[i].root}`;
  found.forEach((b, i) => {
    if (!b) return;
    const { ws, dir, panes, host } = spots[i];
    if (b.error) return void all.set(`${host || ""}\0${dir}`, { ...b, id: dir, repo: "~", branch: ws.displayName(), base: "", clashes: [], agents: [], conflicts: [], ws, panes, host, dir });
    const had = all.get(idOf(i));
    if (had) return void had.panes.push(...panes);
    all.set(idOf(i), { ...b, id: idOf(i), repo: b.common.replace(/\/\.git$/, "").split("/").pop(), clashes: b.clashes.map((c) => ({ ...c, id: idOf(c.i) })), ws, panes: [...panes], host, dir });
  });
  return inOrder([...all.values()].map((b) => ({
    ...b, agents: b.panes.filter((p) => p.vendors.length).map((p) => paneState(p)),
    ci: ciOf(b), fixable: ciOf(b)?.state === "failed" && ciOf(b).sha === b.head, tests: app.failingTests(b.ws)?.core || null,
  })));
}

/** What scripts get to know of one. */
export const plain = (b) => ({
  branch: b.branch, repo: b.repo, base: b.base, state: b.verdict.state, why: b.verdict.text, workspace: b.ws.displayName(), directory: b.root || b.dir, host: b.host,
  ahead: b.ahead || 0, behind: b.behind || 0, added: b.added || 0, removed: b.removed || 0, conflicts: b.conflicts, clashes: b.clashes.map(({ branch, files }) => ({ branch, files })),
});

export class LandPane {
  constructor(ws, { id }, app) {
    Object.assign(this, {
      kind: "land", ws, app, id: /^[0-9a-f]{12}$/.test(id || "") ? id : newId(),
      status: {}, procs: [], vendors: [], unreadAt: 0, title: "Ready to Land", url: "", osc: null, fg: null, asking: null, claude: null, lastOutput: 0,
    });
    this.rows = [];
    this.$sum = el("span.rv-sum", { role: "status" });
    this.$body = el("div.rv-body", { tabindex: "0", role: "region", "aria-label": "Ready to Land", on: { focusin: () => app.onPaneFocus(this) } });
    this.el = el("div.pane.browser.review",
      el("div.br-bar", el("b.ld-title", { text: "Ready to Land" }), this.$sum, el("button.tool.br-btn", { text: "✕", title: "Close", "aria-label": "Close", on: { click: () => this.hangup() } })), this.$body);
    this.el.pane = this;
  }

  attach() {
    if (this.timer) return;
    this.timer = setInterval(() => this.el.offsetWidth && !document.hidden && this.load(), 4000);
    this.load();
  }

  async load() {
    if (this.loading || this.busy) return;
    this.loading = true;
    try {
      this.rows = await landing(this.app);
    } catch (e) {
      this.$sum.textContent = e.message;
      return;
    } finally {
      this.loading = false;
    }
    if (this.timer !== null) this.draw();
  }

  draw() {
    const { rows } = this;
    const seen = JSON.stringify(rows.map((b) => [plain(b), b.head, b.dirty, b.ws.opinion?.state, b.fixable, !!b.ws.fixing, b.panes.map((p) => p.vendors.length && paneState(p)), b.panes.flatMap((p) => p.vendors)]));
    if (seen === this.seen) return;
    this.seen = seen;
    this.lastOutput = Date.now();
    const ready = rows.filter((b) => b.verdict.state === "ready").length;
    this.url = `${ready} of ${rows.length} ready`;
    if (!this.said) this.$sum.textContent = rows.length ? this.url : "";
    const at = this.$body.contains(document.activeElement) ? document.activeElement.dataset.at : null;
    const repos = [...new Set(rows.map((b) => b.repo))];
    this.$body.replaceChildren(...repos.flatMap((r) => [
      ...(repos.length > 1 && r !== "~" ? [el("div.ld-repo", { text: r })] : []), ...rows.filter((b) => b.repo === r).map((b) => this.row(b)),
    ]), ...(rows.length ? [] : [el("div.notes-empty", { text: "No branches yet. Give each agent a branch of its own (New Git Worktree), and what they finish shows up here in the order to merge it." })]));
    if (at) [...this.$body.querySelectorAll("[data-at]")].find((x) => x.dataset.at === at)?.focus({ preventScroll: true });
  }

  row(b) {
    const { state, text } = b.verdict;
    const agent = b.panes.find((p) => p.vendors.length);
    const btn = (name, title, fn, main = false) => el(`button.set-btn${main ? ".dlg-ok" : ""}`, { text: name, title, "data-at": `${b.id} ${name}`, on: { click: fn } });
    const op = b.ws.opinion;
    return el(`div.ld-row.${state}`, { role: "group", "aria-label": `${b.branch}: ${text}` },
      el("div.ld-head", el("span.ld-dot", { "aria-hidden": "true" }),
        el("button.ld-name", { text: b.branch, title: `Go to ${b.ws.displayName()}`, "data-at": `${b.id} go`, on: { click: () => (agent ? this.app.focusPane(agent) : this.app.select(b.ws)) } }),
        ...[...new Set(b.panes.flatMap((p) => p.vendors))].map((v) => vendorIcon(v, 12)),
        b.error ? null : el("span.ld-size", { title: `${b.ahead} commit${b.ahead === 1 ? "" : "s"}${b.behind ? `, ${b.behind} behind ${b.base}` : ""}` }, el("span.rv-plus", { text: `+${b.added}` }), " ", el("span.rv-minus", { text: `−${b.removed}` }))),
      el("div.ld-why", { text }),
      ...b.clashes.map((c) => el("div.ld-clash", { text: `Doesn't go together with ${c.branch}: both change ${names(c.files)}. Whichever lands second has to be adapted.` })),
      b.error || state === "empty" ? null : el("div.ld-acts",
        state === "ready" && b.local ? btn("Land", `Merge it into ${b.base}`, () => this.land(b), true) : null,
        state === "conflict" && agent && paneState(agent) === "idle" ? btn("Ask to Resolve", `Tell ${this.app.agentName(agent)} to merge ${b.base} and resolve the conflicts`, () => this.resolve(b, agent), true) : null,
        b.fixable && agent && paneState(agent) === "idle" ? (b.ws.fixing ? el("span.ld-op", { text: "Reading CI's log…" })
          : btn("Ask to Fix", `Send ${this.app.agentName(agent)} what failed in CI, with the end of the log`, () => this.fix(b, agent), true)) : null,
        btn("Review", "See the whole branch's changes", () => this.app.openReview(b.ws, b.root, b.dirty && !b.ahead ? "commit" : "branch")),
        op?.state === "running" ? el("span.ld-op", { text: `${op.name} is reviewing…` })
          : op ? btn(`${op.name}'s Review`, "See what it said", () => this.app.openReview(b.ws, b.root, "branch"))
            : btn("Second Opinion", "Have another vendor's agent review it", () => this.app.secondOpinion(b.ws, { dir: b.root, author: agent }))));
  }

  say(text) {
    this.said = text;
    this.$sum.textContent = text;
    clearTimeout(this.sayT);
    this.sayT = setTimeout(() => { this.said = null; this.$sum.textContent = this.url; }, 8000);
  }

  async land(b) {
    const other = b.clashes.length ? ` ${b.clashes.map((c) => c.branch).join(" and ")} will have to be adapted afterwards.` : "";
    const unread = b.ws.opinion?.state === "done" ? "" : " No other agent has reviewed it.";
    const yes = await ask({ title: `Merge ${b.branch} into ${b.base}?`, text: `${b.ahead} commit${b.ahead === 1 ? "" : "s"}, +${b.added} −${b.removed}. ${b.verdict.text}.${unread}${other} It is merged on ${b.host || "this computer"} only: nothing is pushed.`, ok: "Merge" });
    if (!yes) return;
    this.busy = true;
    this.say(`Merging ${b.branch}…`);
    const r = await api.land(b.root, { head: b.head, baseHead: b.baseHead }, b.host);
    this.busy = false;
    this.say(r.error ? `Not merged: ${r.error}` : `${b.branch} is in ${b.base}. Not pushed.`);
    this.load();
  }

  async fix(b, agent) {
    const asked = this.app.fixCI(b.ws, agent, b.ci).then(() => `Sent it to ${this.app.agentName(agent)}`, (e) => `Not sent: ${e.message}`);
    this.draw();
    this.say(await asked);
    this.draw();
    this.load();
  }

  resolve(b, agent) {
    reply(agent, resolveMessage(b));
    this.say(`Asked ${this.app.agentName(agent)}`);
    this.load();
  }

  cwd() { return this.ws.panes.find((p) => !p.kind)?.cwd() || this.app.env.home; }
  focus() { this.$body.focus({ preventScroll: true }); }
  hasFocus() { return this.el.contains(document.activeElement); }
  snapshot() { return `Ready to Land: ${this.url}`; }
  text() { return this.rows.map((b) => `${b.branch}: ${b.verdict.text}`).join("\n"); }
  serialize() { return { id: this.id, land: true }; }
  hangup() { this.ws.closePane(this); }
  dispose() { clearInterval(this.timer); this.timer = null; clearTimeout(this.sayT); }

  // a terminal has these
  refit() {}
  applySettings() {}
  setFontSize() {}
  started() {}
  activity() { return null; }
}
