// A workspace: one sidebar entry holding a tree of split panes.
// Or several trees: tabs, of which one shows.
//   node = {split: "h"|"v", ratio, a, b, el} | {pane}
import { Pane } from "./pane.js";
import { BrowserPane } from "./browser.js";
import { ReviewPane } from "./review.js";
import { el, newId, basename } from "./util.js";

export class Workspace {
  constructor(app, { layout, cwd, name, run, url, ssh } = {}) {
    this.app = app;
    this.ssh = ssh || null; // the host its terminals and pages are on, if not this one
    this.id = newId();
    this.group = null;
    // tree-style sidebar: a workspace can hold child workspaces
    this.parent = null;
    this.children = [];
    this.collapsed = false;
    this.name = name || null;
    this.panes = [];
    this.note = "";
    this.ports = [];
    this.progress = null; // {value, label} from `maeve set-progress`
    this.logs = []; // [{level, source, message, t}]
    this.branch = null;
    this.pr = null;
    this.ci = null; // {state, workflow, detail, url, title}: GitHub Actions for the branch
    this.el = el("div.ws-root");
    this.$tabs = el("div.tab-bar", { role: "tablist" });
    this.el.append(this.$tabs);
    this.tabs = [];
    this.tab = null; // the one that shows: {root, el, focused, name}
    if (layout?.tabs?.length) {
      for (const t of layout.tabs) this._addTab(t.layout, null, t.name);
      this.tab = this.tabs[layout.tab] || this.tabs[0];
    } else this._addTab(layout || (url ? { browser: url } : { cwd: cwd || (ssh ? "~" : app.env.home) }), run);
    this.showTab(this.tab, false);
  }

  // ---- tabs. root and focused are the shown tab's
  get root() {
    return this.tab.root;
  }

  get focused() {
    return this.tab?.focused || null;
  }

  /** Focusing a pane shows its tab. */
  set focused(p) {
    const t = p && this.tabOf(p);
    if (!t) return;
    t.focused = p;
    if (t !== this.tab) this.showTab(t, false);
  }

  tabOf(p) {
    return this.tabs.find((t) => panesIn(t.root).includes(p));
  }

  _addTab(layout, run, name = null) {
    const t = { root: this._build(layout, run), el: el("div.tab-body"), focused: null, name };
    t.el.append(nodeEl(t.root));
    t.focused = panesIn(t.root)[0];
    this.tabs.push(t);
    this.tab ||= t;
    this.el.append(t.el);
    return t;
  }

  newTab({ cwd, run, url, focus = true } = {}) {
    const from = this.focused;
    const t = this._addTab(url ? { browser: url } : { cwd: cwd || from?.cwd() }, run);
    const p = t.focused;
    this.app.registerPane(p);
    if (focus) this.showTab(t);
    p.attach();
    this.drawTabs();
    this.app.refreshSoon();
    this.app.saveSoon();
    return p;
  }

  showTab(t, focus = true) {
    this.tab = t;
    for (const x of this.tabs) x.el.classList.toggle("on", x === t);
    this.drawTabs();
    requestAnimationFrame(() => {
      for (const p of panesIn(t.root)) p.refit();
      if (focus && this.app.cur === this) t.focused?.focus();
    });
  }

  stepTab(d) {
    if (this.tabs.length < 2) return;
    this.showTab(this.tabs[(this.tabs.indexOf(this.tab) + d + this.tabs.length) % this.tabs.length]);
    this.app.saveSoon();
  }

  tabTitle(t) {
    const p = t.focused;
    // shells set user@host:dir as the title: the same in every tab
    const title = /^\S+@[\w.-]+:/.test(p.title) ? "" : p.title;
    return t.name || title || p.fg || basename(p.cwd());
  }

  /** The row of tabs, there once there are two. */
  drawTabs() {
    const many = this.tabs.length > 1;
    const key = many ? JSON.stringify(this.tabs.map((t) => [this.tabTitle(t), t === this.tab, panesIn(t.root).some((p) => p.unreadAt || p.asking)])) : "";
    if (key === this._tabKey) return;
    this._tabKey = key;
    this.$tabs.classList.toggle("on", many);
    this.$tabs.replaceChildren(...(many ? this.tabs.map((t) => {
      const title = this.tabTitle(t);
      return el(`div.tab${t === this.tab ? ".on" : ""}`, {
        role: "tab", title, "aria-selected": String(t === this.tab),
        on: {
          pointerdown: (e) => e.button === 0 && !e.target.closest("button") && this.showTab(t),
          auxclick: (e) => e.button === 1 && this.closeTab(t),
        },
      }, panesIn(t.root).some((p) => p.unreadAt || p.asking) ? el("span.ws-dot", { text: "●" }) : null, el("span.tab-name", { text: title }),
      el("button.tab-x", { text: "✕", "aria-label": `Close ${title}`, on: { click: () => this.closeTab(t) } }));
    }) : []), ...(many ? [el("button.tool.tab-new", { text: "+", title: "New tab", on: { click: () => this.newTab() } })] : []));
  }

  closeTab(t) {
    for (const p of panesIn(t.root)) p.hangup();
  }

  // ---- layout tree
  _build(node, run) {
    if (node && node.split) {
      const n = { split: node.split === "v" ? "v" : "h", ratio: clamp(+node.ratio || 0.5) };
      n.a = this._build(node.a, run);
      n.b = this._build(node.b);
      this._mountSplit(n);
      return n;
    }
    const p = node?.review ? new ReviewPane(this, { id: node.id, dir: node.review }, this.app) : node?.browser ? new BrowserPane(this, { id: node.id, url: node.browser }, this.app) : new Pane(this, { id: node?.id, cwd: node?.cwd, run: node?.run || run, claude: node?.claude, status: node?.status }, this.app);
    this.panes.push(p);
    return { pane: p };
  }

  _mountSplit(n) {
    const div = el(`div.split.${n.split}`);
    const handle = el("div.divider");
    n.el = div;
    div.append(nodeEl(n.a), handle, nodeEl(n.b));
    applyRatio(n);
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add("resizing");
      const r = div.getBoundingClientRect();
      const move = (ev) => {
        const f = n.split === "h" ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
        n.ratio = clamp(f);
        applyRatio(n);
      };
      const up = () => {
        document.body.classList.remove("resizing");
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        this.app.saveSoon();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
    handle.addEventListener("dblclick", () => {
      n.ratio = 0.5;
      applyRatio(n);
    });
  }

  serialize() {
    const ser = (n) => {
      if (n.split) return { split: n.split, ratio: Math.round(n.ratio * 1000) / 1000, a: ser(n.a), b: ser(n.b) };
      if (n.pane.serialize) return n.pane.serialize();
      const leaf = { cwd: n.pane.cwd(), id: n.pane.id };
      if (n.pane.claude) leaf.claude = n.pane.claude;
      if (Object.keys(n.pane.status).length) leaf.status = n.pane.status;
      return leaf;
    };
    if (this.tabs.length === 1) return ser(this.root);
    return { tabs: this.tabs.map((t) => ({ layout: ser(t.root), ...(t.name ? { name: t.name } : {}) })), tab: this.tabs.indexOf(this.tab) };
  }

  /** Parent split of the node holding pane p, and which side it is on. */
  _find(p, n = this.tabOf(p)?.root, parent = null, side = null) {
    if (!n) return null;
    if (n.pane === p) return { node: n, parent, side };
    if (n.split) return this._find(p, n.a, n, "a") || this._find(p, n.b, n, "b");
    return null;
  }

  attach() {
    for (const p of this.panes) p.attach();
  }

  // ---- splits
  split(dir, { from, cwd, run, url, review, focus = true } = {}) {
    const p = from || this.focused || this.panes[this.panes.length - 1];
    const found = this._find(p);
    if (!found) return;
    const fresh = review ? new ReviewPane(this, { dir: review }, this.app) : url ? new BrowserPane(this, { url }, this.app) : new Pane(this, { cwd: cwd || p.cwd(), run }, this.app);
    this.panes.push(fresh);
    this.app.registerPane(fresh);
    const oldEl = nodeEl(found.node);
    const n = { split: dir, ratio: 0.5, a: { pane: p }, b: { pane: fresh } };
    const holder = oldEl.parentNode;
    const next = oldEl.nextSibling;
    this._mountSplit(n);
    if (found.parent) found.parent[found.side] = n;
    else this.tabOf(p).root = n;
    holder.insertBefore(n.el, next);
    fresh.attach();
    requestAnimationFrame(() => {
      p.refit();
      fresh.refit();
      if (focus) fresh.focus();
    });
    this.app.refreshSoon();
    this.app.saveSoon();
    return fresh;
  }

  /** The pane's shell exited: drop it, collapsing its split. */
  closePane(p) {
    const found = this._find(p);
    if (!found) return;
    const tab = this.tabOf(p);
    this.panes = this.panes.filter((x) => x !== p);
    this.app.forgetPane(p);
    if (!found.parent) {
      p.dispose();
      if (this.tabs.length === 1) return this.app.removeWorkspace(this);
      const i = this.tabs.indexOf(tab);
      this.tabs.splice(i, 1);
      tab.el.remove();
      if (this.tab === tab) this.showTab(this.tabs[Math.min(i, this.tabs.length - 1)]);
      this.drawTabs();
      this.app.refreshSoon();
      this.app.saveSoon();
      return;
    }
    const sibling = found.side === "a" ? found.parent.b : found.parent.a;
    const up = this._parentOf(found.parent, tab.root);
    const sibEl = nodeEl(sibling);
    found.parent.el.replaceWith(sibEl);
    // the survivor takes the closed split's place, and its size: the ratio of the split
    // it moves into, or the whole workspace (its old half-share would leave a gap)
    if (up) {
      up.parent[up.side] = sibling;
      applyRatio(up.parent);
    } else {
      tab.root = sibling;
      sibEl.style.flex = "";
    }
    p.dispose();
    tab.focused = panesIn(tab.root).pop();
    requestAnimationFrame(() => {
      for (const x of panesIn(tab.root)) x.refit();
      if (this.app.cur === this && this.tab === tab) tab.focused?.focus();
    });
    this.app.refreshSoon();
    this.app.saveSoon();
  }

  _parentOf(target, n, parent = null, side = null) {
    if (n === target) return parent ? { parent, side } : null;
    if (!n.split) return undefined;
    const a = this._parentOf(target, n.a, n, "a");
    if (a !== undefined) return a;
    return this._parentOf(target, n.b, n, "b");
  }

  close() {
    for (const p of [...this.panes]) p.hangup();
  }

  focusDirection(dx, dy) {
    const cur = this.focused;
    if (!cur) return;
    const cb = cur.el.getBoundingClientRect();
    const cx = cb.left + cb.width / 2;
    const cy = cb.top + cb.height / 2;
    let best = null;
    let bestD = Infinity;
    for (const p of panesIn(this.root)) {
      if (p === cur) continue;
      const b = p.el.getBoundingClientRect();
      if (dx > 0 && b.left < cb.right - 1) continue;
      if (dx < 0 && b.right > cb.left + 1) continue;
      if (dy > 0 && b.top < cb.bottom - 1) continue;
      if (dy < 0 && b.bottom > cb.top + 1) continue;
      const d = (b.left + b.width / 2 - cx) ** 2 + (b.top + b.height / 2 - cy) ** 2;
      if (d < bestD) {
        best = p;
        bestD = d;
      }
    }
    best?.focus();
  }

  // ---- what the sidebar shows
  get unread() {
    return this.panes.some((p) => p.unreadAt);
  }

  displayName() {
    if (this.name) return this.name;
    if (this.panes.every((p) => p.kind)) return (this.focused || this.panes[0])?.title || "Browser";
    const cwd = (this.focused || this.panes[0])?.cwd();
    if (this.ssh) return `${/^(~|\/root|\/(home|Users)\/[^/]+)$/.test(cwd) ? "" : `${basename(cwd)} · `}${this.ssh}`;
    return cwd && cwd !== this.app.env.home ? basename(cwd) : "~";
  }

  /** Every pane's status entries, highest priority first: [{pane, key, st}]. */
  statuses() {
    const out = [];
    this.panes.forEach((pane, i) => {
      for (const [key, st] of Object.entries(pane.status)) out.push({ pane, key, st, i });
    });
    return out.sort((x, y) => (y.st.priority || 0) - (x.st.priority || 0) || x.i - y.i || x.key.localeCompare(y.key));
  }

  /** Vendors whose agents run in this workspace, in pane order, without repeats. */
  vendors() {
    return [...new Set(this.panes.flatMap((p) => p.vendors))];
  }
}

function clamp(f) {
  return Math.min(0.9, Math.max(0.1, Number.isFinite(f) ? f : 0.5));
}

/** A tree's panes, in order. */
function panesIn(n) {
  return n.split ? [...panesIn(n.a), ...panesIn(n.b)] : [n.pane];
}

function nodeEl(n) {
  return n.split ? n.el : n.pane.el;
}

function applyRatio(n) {
  const a = nodeEl(n.a);
  const b = nodeEl(n.b);
  a.style.flex = `${n.ratio} 1 0`;
  b.style.flex = `${1 - n.ratio} 1 0`;
}
