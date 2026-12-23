// A workspace: one sidebar entry holding a tree of split panes.
//   node = {split: "h"|"v", ratio, a, b, el} | {pane}
import { Pane } from "./pane.js";
import { el, newId, basename } from "./util.js";

export class Workspace {
  constructor(app, { layout, cwd, name, run } = {}) {
    this.app = app;
    this.id = newId();
    this.group = null;
    // tree-style sidebar: a workspace can hold child workspaces
    this.parent = null;
    this.children = [];
    this.collapsed = false;
    this.name = name || null;
    this.panes = [];
    this.focused = null;
    this.note = "";
    this.ports = [];
    this.progress = null; // {value, label} from `maeve set-progress`
    this.logs = []; // [{level, source, message, t}]
    this.branch = null;
    this.pr = null;
    this.ci = null; // {state, workflow, detail, url, title}: GitHub Actions for the branch
    this.el = el("div.ws-root");
    this.root = this._build(layout || { cwd: cwd || app.env.home }, run);
    this.el.append(this.root.el || this.root.pane.el);
    this.focused = this.panes[0];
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
    const p = new Pane(this, { id: node?.id, cwd: node?.cwd, run: node?.run || run, claude: node?.claude }, this.app);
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
      const r = div.getBoundingClientRect();
      const move = (ev) => {
        const f = n.split === "h" ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
        n.ratio = clamp(f);
        applyRatio(n);
      };
      const up = () => {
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
      const leaf = { cwd: n.pane.cwd(), id: n.pane.id };
      if (n.pane.claude) leaf.claude = n.pane.claude;
      return leaf;
    };
    return ser(this.root);
  }

  /** Parent split of the node holding pane p, and which side it is on. */
  _find(p, n = this.root, parent = null, side = null) {
    if (n.pane === p) return { node: n, parent, side };
    if (n.split) return this._find(p, n.a, n, "a") || this._find(p, n.b, n, "b");
    return null;
  }

  attach() {
    for (const p of this.panes) p.attach();
  }

  // ---- splits
  split(dir) {
    const p = this.focused || this.panes[this.panes.length - 1];
    const found = this._find(p);
    if (!found) return;
    const fresh = new Pane(this, { cwd: p.cwd() }, this.app);
    this.panes.push(fresh);
    this.app.registerPane(fresh);
    const oldEl = nodeEl(found.node);
    const n = { split: dir, ratio: 0.5, a: { pane: p }, b: { pane: fresh } };
    const holder = oldEl.parentNode;
    const next = oldEl.nextSibling;
    this._mountSplit(n);
    if (found.parent) found.parent[found.side] = n;
    else this.root = n;
    holder.insertBefore(n.el, next);
    fresh.attach();
    requestAnimationFrame(() => {
      p.refit();
      fresh.focus();
    });
    this.app.refreshSoon();
    this.app.saveSoon();
  }

  /** The pane's shell exited: drop it, collapsing its split. */
  closePane(p) {
    const found = this._find(p);
    if (!found) return;
    this.panes = this.panes.filter((x) => x !== p);
    this.app.forgetPane(p);
    if (!found.parent) {
      p.dispose();
      this.app.removeWorkspace(this);
      return;
    }
    const sibling = found.side === "a" ? found.parent.b : found.parent.a;
    const up = this._parentOf(found.parent);
    const sibEl = nodeEl(sibling);
    found.parent.el.replaceWith(sibEl);
    // the survivor takes the closed split's place, and its size: the ratio of the split
    // it moves into, or the whole workspace (its old half-share would leave a gap)
    if (up) {
      up.parent[up.side] = sibling;
      applyRatio(up.parent);
    } else {
      this.root = sibling;
      sibEl.style.flex = "";
    }
    p.dispose();
    this.focused = this.panes[this.panes.length - 1];
    requestAnimationFrame(() => {
      for (const x of this.panes) x.refit();
      if (this.app.cur === this) this.focused?.focus();
    });
    this.app.refreshSoon();
    this.app.saveSoon();
  }

  _parentOf(target, n = this.root, parent = null, side = null) {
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
    for (const p of this.panes) {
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
    const cwd = (this.focused || this.panes[0])?.cwd();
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

function nodeEl(n) {
  return n.split ? n.el : n.pane.el;
}

function applyRatio(n) {
  const a = nodeEl(n.a);
  const b = nodeEl(n.b);
  a.style.flex = `${n.ratio} 1 0`;
  b.style.flex = `${1 - n.ratio} 1 0`;
}
