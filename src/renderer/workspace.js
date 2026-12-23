// A workspace: one sidebar entry holding a tree of split panes.
// Or several trees: tabs, of which one shows.
//   node = {split: "h"|"v", ratio, a, b, el} | {pane}
import { Pane } from "./pane.js";
import { BrowserPane } from "./browser.js";
import { ReviewPane } from "./review.js";
import { NotesPane } from "./notes.js";
import { FilesPane } from "./files.js";
import { ask } from "./dialog.js";
import { el, newId, basename, resolveColor, GROUP_COLORS } from "./util.js";
import { folderColour, readColour } from "../shared/colours.js";

const AGENTS = { claude: "claude", codex: "codex", cursor: "cursor-agent", gemini: "gemini", copilot: "copilot" };

export class Workspace {
  constructor(app, { layout, cwd, name, run, url, ssh, theme } = {}) {
    this.app = app;
    this.theme = theme || null; // for its terminals, over the window's
    this.ssh = ssh || null; // the host its terminals and pages are on, if not this one
    this.id = newId();
    this.group = null;
    // tree-style sidebar: a workspace can hold child workspaces
    this.parent = null;
    this.children = [];
    this.collapsed = false;
    this.name = name || null;
    this.icon = null;
    this.color = null; // its own, over its folder's and its group's
    this.about = ""; // a line of the user's about it
    this.pinned = false; // kept at the top of its group
    this.muted = false; // no notifications from it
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
      for (const t of layout.tabs) this._addTab(t.layout, null, t.name, readColour(t.color));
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

  /** The colour of its edge in the sidebar, or null. */
  colour() {
    const dir = !this.ssh && this.focused?.cwd();
    return resolveColor(this.color) || (dir && resolveColor(folderColour(this.app.folderRules, dir, this.app.env.home))) || (this.group?.name != null ? GROUP_COLORS[this.group.color] : null);
  }

  tabOf(p) {
    return this.tabs.find((t) => panesIn(t.root).includes(p));
  }

  _addTab(layout, run, name = null, color = null) {
    const t = { root: this._build(layout, run), el: el("div.tab-body"), focused: null, name, color };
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
    if (this.zoomed && this.tabOf(this.zoomed) !== t) this.zoom(null); // it would hide this tab's panes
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
    return t.name || p.name || title || p.fg || basename(p.cwd());
  }

  /** The row of tabs, there once there are two. */
  drawTabs() {
    const many = this.tabs.length > 1;
    const key = many ? JSON.stringify(this.tabs.map((t) => [this.tabTitle(t), t.color, t === this.tab, panesIn(t.root).some((p) => p.unreadAt || p.asking)])) : "";
    if (key === this._tabKey) return;
    this._tabKey = key;
    this.$tabs.classList.toggle("on", many);
    this.$tabs.replaceChildren(...(many ? this.tabs.map((t) => {
      const title = this.tabTitle(t);
      return el(`div.tab${t === this.tab ? ".on" : ""}`, {
        role: "tab", title, "aria-selected": String(t === this.tab),
        style: resolveColor(t.color) ? { boxShadow: `inset 0 2px ${resolveColor(t.color)}` } : {},
        on: {
          pointerdown: (e) => e.button === 0 && !e.target.closest("button") && this.showTab(t),
          auxclick: (e) => e.button === 1 && this.closeTab(t),
          dblclick: (e) => !e.target.closest("button") && this.renameTab(t),
          contextmenu: (e) => { e.preventDefault(); this.tabMenu(t); },
        },
      }, panesIn(t.root).some((p) => p.unreadAt || p.asking) ? el("span.ws-dot", { text: "●" }) : null, el("span.tab-name", { text: title }),
      el("button.tab-x", { text: "✕", "aria-label": `Close ${title}`, on: { click: () => this.closeTab(t) } }));
    }) : []), ...(many ? [el("button.tool.tab-new", { text: "+", title: "New tab", on: { click: () => this.newTab() } })] : []));
  }

  async renameTab(t = this.tab) {
    const name = await ask({ title: "Rename tab", input: true, empty: true, value: t.name || this.tabTitle(t), placeholder: "Automatic", ok: "Rename" });
    if (name == null) return;
    t.name = name.trim() || null;
    this.drawTabs();
    this.app.saveSoon();
  }

  async tabMenu(t) {
    const others = this.tabs.filter((x) => x !== t);
    const id = await window.maeve.popupMenu([
      { id: "rename", label: "Rename…" },
      { label: "Colour", submenu: [{ id: "color:", label: `${t.color ? "" : "✓ "}None` }, ...Object.keys(GROUP_COLORS).map((c) => ({ id: `color:${c}`, label: (c === t.color ? "✓ " : "") + c[0].toUpperCase() + c.slice(1) }))] },
      null,
      { id: "close", label: "Close Tab" },
      { id: "others", label: "Close Other Tabs", enabled: others.length > 0 },
    ]);
    if (id === "rename") this.renameTab(t);
    else if (id === "close") this.closeTab(t);
    else if (id === "others") others.forEach((x) => this.closeTab(x));
    else if (id?.startsWith("color:")) {
      t.color = id.slice(6) || null;
      this.drawTabs();
      this.app.saveSoon();
    }
  }

  /** The pane after the focused one in its tab, or before it, round and round. */
  stepPane(d) {
    const all = panesIn(this.root);
    const next = all[(all.indexOf(this.focused) + d + all.length) % all.length];
    if (this.zoomed && next !== this.zoomed) this.zoom(next);
    next?.focus();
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
    const p = node?.files ? new FilesPane(this, { id: node.id, dir: node.files, file: node.file }, this.app) : node?.notes ? new NotesPane(this, { id: node.id }, this.app) : node?.review ? new ReviewPane(this, { id: node.id, dir: node.review }, this.app) : node?.browser ? new BrowserPane(this, { id: node.id, url: node.browser, size: node.size }, this.app) : new Pane(this, { id: node?.id, cwd: node?.cwd, run: node?.run || run, claude: node?.claude, name: node?.name, resume: node?.resume, asleep: node?.asleep, status: node?.status }, this.app);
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

  /** with commands: what each terminal runs too, for a saved layout. */
  serialize(commands = false) {
    const ser = (n) => {
      if (n.split) return { split: n.split, ratio: Math.round(n.ratio * 1000) / 1000, a: ser(n.a), b: ser(n.b) };
      if (n.pane.serialize) return n.pane.serialize();
      const leaf = { cwd: n.pane.cwd(), id: n.pane.id };
      if (n.pane.name) leaf.name = n.pane.name;
      if (commands) {
        const run = AGENTS[n.pane.vendors[0]] || (n.pane.fg && !n.pane.fg.endsWith("…") ? n.pane.fg : null);
        if (run) leaf.run = run;
      }
      if (n.pane.resume) leaf.resume = n.pane.resume;
      if (n.pane.codex) leaf.codex = n.pane.codex;
      if (n.pane.asleep) leaf.asleep = n.pane.asleep;
      if (n.pane.claude || n.pane.asleep) leaf.claude = n.pane.claude || n.pane.asleep;
      if (Object.keys(n.pane.status).length) leaf.status = n.pane.status;
      return leaf;
    };
    if (this.tabs.length === 1) return ser(this.root);
    return { tabs: this.tabs.map((t) => ({ layout: ser(t.root), ...(t.name ? { name: t.name } : {}), ...(t.color ? { color: t.color } : {}) })), tab: this.tabs.indexOf(this.tab) };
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
  /** Split pane p's place in two, the other half for node. */
  _insert(p, node, dir, first = false) {
    const found = this._find(p);
    if (this.zoomed) this.zoom(null);
    const tab = this.tabOf(p);
    const oldEl = nodeEl(found.node);
    const n = { split: dir, ratio: 0.5, a: first ? node : { pane: p }, b: first ? { pane: p } : node };
    const holder = oldEl.parentNode;
    const next = oldEl.nextSibling;
    this._mountSplit(n);
    if (found.parent) found.parent[found.side] = n;
    else tab.root = n;
    holder.insertBefore(n.el, next);
    if (found.parent) applyRatio(found.parent);
    return n;
  }

  split(dir, { from, cwd, run, url, review, files, notes, focus = true } = {}) {
    const p = from || this.focused || this.panes[this.panes.length - 1];
    const found = this._find(p);
    if (!found) return;
    const fresh = files ? new FilesPane(this, files, this.app) : notes ? new NotesPane(this, {}, this.app) : review ? new ReviewPane(this, { dir: review }, this.app) : url ? new BrowserPane(this, { url }, this.app) : new Pane(this, { cwd: cwd || p.cwd(), run }, this.app);
    this.panes.push(fresh);
    this.app.registerPane(fresh);
    this._insert(p, { pane: fresh }, dir);
    this.even();
    fresh.attach();
    requestAnimationFrame(() => {
      panesIn(this.root).forEach((x) => x.refit());
      if (focus) fresh.focus();
    });
    this.app.refreshSoon();
    this.app.saveSoon();
    return fresh;
  }

  /** Take a pane out of its tree, giving its space to its neighbour. "tab" or "workspace"
   * says that it was the last one there, and that is gone too. */
  _remove(p) {
    const found = this._find(p);
    if (!found) return null;
    const tab = this.tabOf(p);
    if (this.zoomed) this.zoom(null);
    this.panes = this.panes.filter((x) => x !== p);
    if (!found.parent) {
      if (this.tabs.length === 1) return "workspace";
      const i = this.tabs.indexOf(tab);
      this.tabs.splice(i, 1);
      tab.el.remove();
      if (this.tab === tab) this.showTab(this.tabs[Math.min(i, this.tabs.length - 1)]);
      this.drawTabs();
      return "tab";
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
    tab.focused = panesIn(tab.root).pop();
    requestAnimationFrame(() => {
      for (const x of panesIn(tab.root)) x.refit();
      if (this.app.cur === this && this.tab === tab) tab.focused?.focus();
    });
    return "pane";
  }

  /** The pane's shell exited: drop it, collapsing its split. */
  closePane(p) {
    if (!this.closing) this.app.remember(this, p); // else it is remembered whole, or archived
    const was = this._remove(p);
    if (!was) return;
    this.app.forgetPane(p);
    p.dispose();
    if (p.term) window.maeve.forgetScreen(p.id);
    if (was === "workspace") return this.app.removeWorkspace(this);
    this.even();
    this.app.refreshSoon();
    this.app.saveSoon();
  }

  /** Put a pane, wherever it is, beside `at` in this workspace (dir h or v, first: before
   * it), or without `at` in a tab of its own. What runs in it doesn't notice. */
  movePane(p, { at = null, dir = "h", first = false } = {}) {
    const from = p.ws;
    if (p === at || (!at && from === this && panesIn(this.tabOf(p).root).length === 1)) return;
    if (p.ws.ssh !== this.ssh) throw new Error("a pane can't move to another computer");
    const was = from._remove(p);
    p.ws = this;
    this.panes.push(p);
    p.el.style.flex = "";
    if (at) this._insert(at, { pane: p }, dir, first);
    else {
      const t = { root: { pane: p }, el: el("div.tab-body"), focused: p, name: null };
      t.el.append(p.el);
      this.tabs.push(t);
      this.el.append(t.el);
      this.showTab(t);
    }
    p.moved?.();
    if (was === "workspace") this.app.removeWorkspace(from);
    this.app.focusPane(p);
    requestAnimationFrame(() => this.panes.forEach((x) => x.refit()));
    this.app.saveSoon();
  }

  /** Two panes trade places. */
  swap(p, q) {
    const a = this._find(p);
    const b = this._find(q);
    if (!a || !b || p === q) return;
    const mark = el("div");
    p.el.replaceWith(mark);
    q.el.replaceWith(p.el);
    mark.replaceWith(q.el);
    a.node.pane = q;
    b.node.pane = p;
    for (const f of [a, b]) {
      if (f.parent) applyRatio(f.parent);
      else nodeEl(f.node).style.flex = "";
    }
    this.panes.forEach((x) => x.refit());
    p.focus();
    this.app.saveSoon();
  }

  /** Show one pane over the others in its tab; again, or null, puts it back. */
  zoom(p) {
    const on = p && this.zoomed !== p ? p : null;
    this.zoomed?.el.classList.remove("zoomed");
    this.zoomed = on;
    on?.el.classList.add("zoomed");
    this.el.classList.toggle("zooming", !!on);
    requestAnimationFrame(() => this.panes.forEach((x) => x.refit()));
    this.app.refreshSoon();
  }

  /** Move the divider nearest to the pane that way, by a share of its split. */
  resize(p, dx, dy, by = 0.04) {
    const want = dx ? "h" : "v";
    for (let f = this._find(p); f?.parent; f = { ...this._parentOf(f.parent, this.tabOf(p).root), node: f.parent }) {
      if (f.parent.split !== want) continue;
      f.parent.ratio = clamp(f.parent.ratio + (dx + dy) * by);
      applyRatio(f.parent);
      this.app.saveSoon();
      return;
    }
  }

  /** Give a pane a share (0 to 1) of the split it is in. */
  /** The even-splits setting: panes side by side (or above each other) get the same size. */
  even() {
    if (!this.app.settings["even-splits"] || !this.root) return;
    const count = (n, dir) => (n.split === dir ? count(n.a, dir) + count(n.b, dir) : 1);
    const walk = (n) => {
      if (!n.split) return;
      const a = count(n.a, n.split);
      n.ratio = clamp(a / (a + count(n.b, n.split)));
      applyRatio(n);
      walk(n.a);
      walk(n.b);
    };
    walk(this.root);
    requestAnimationFrame(() => panesIn(this.root).forEach((x) => x.refit()));
  }

  /** The grow-focused setting: this pane gets most of its tab. */
  grow(p) {
    const share = this.app.settings["grow-focused"] / 100;
    if (!share || this.zoomed || panesIn(this.root).length < 2 || this.grown === p) return;
    this.grown = p;
    this.setShare(p, share, share);
    requestAnimationFrame(() => panesIn(this.root).forEach((x) => x.refit()));
  }

  setShare(p, width, height) {
    for (const [want, share] of [["h", width], ["v", height]]) {
      if (!share) continue;
      for (let f = this._find(p); f?.parent; f = { ...this._parentOf(f.parent, this.tabOf(p).root), node: f.parent }) {
        if (f.parent.split !== want) continue;
        f.parent.ratio = clamp(f.side === "a" ? share : 1 - share);
        applyRatio(f.parent);
        break;
      }
    }
  }

  /** Lay the shown tab's panes out anew. main-*: the first pane large, with `ratio`. */
  arrange(how, ratio = 0.5) {
    const all = panesIn(this.root);
    if (all.length < 2) return;
    const chain = (list, split) => {
      if (list.length === 1) return list[0];
      return { split, ratio: 1 / list.length, a: list[0], b: chain(list.slice(1), split) };
    };
    const leaves = all.map((pane) => ({ pane }));
    let tree;
    if (how === "main-vertical") tree = { split: "h", ratio, a: leaves[0], b: chain(leaves.slice(1), "v") };
    else if (how === "main-horizontal") tree = { split: "v", ratio, a: leaves[0], b: chain(leaves.slice(1), "h") };
    else if (how === "even-horizontal") tree = chain(leaves, "h");
    else if (how === "even-vertical") tree = chain(leaves, "v");
    else if (how === "tiled") {
      const cols = Math.ceil(Math.sqrt(all.length));
      const rows = [];
      for (let i = 0; i < leaves.length; i += cols) rows.push(chain(leaves.slice(i, i + cols), "h"));
      tree = chain(rows, "v");
    } else throw new Error(`no layout is called "${how}" (try: tiled, even-horizontal, even-vertical, main-horizontal, main-vertical)`);
    this.zoom(null);
    const mount = (n) => {
      if (!n.split) return;
      n.ratio = clamp(n.ratio);
      mount(n.a);
      mount(n.b);
      this._mountSplit(n);
    };
    mount(tree);
    this.tab.root = tree;
    tree.el.style.flex = "";
    this.tab.el.querySelector(":scope > .split")?.remove();
    this.tab.el.prepend(tree.el);
    requestAnimationFrame(() => all.forEach((x) => x.refit()));
    this.app.saveSoon();
  }

  _parentOf(target, n, parent = null, side = null) {
    if (n === target) return parent ? { parent, side } : null;
    if (!n.split) return undefined;
    const a = this._parentOf(target, n.a, n, "a");
    if (a !== undefined) return a;
    return this._parentOf(target, n.b, n, "b");
  }

  /** archived: it is kept elsewhere, and so is its folder. */
  async close(archived = false) {
    if (!archived) this.app.rememberWs(this);
    this.closing = true;
    const dirs = [...new Set(this.panes.filter((p) => p.term).map((p) => p.cwd()))];
    Promise.all([...this.panes].map((p) => p.hangup())).then(() => {
      // the user kept a file that isn't saved: what is left closes by itself later
      if (this.panes.some((p) => p.dirty)) this.closing = false;
    });
    // a worktree nobody else is in, with nothing unsaved: its folder has done its job
    if (archived || dirs.length !== 1 || !this.app.settings["tidy-worktrees"]) return;
    const [dir] = dirs;
    const r = await window.maeve.isWorktree(dir, this.ssh);
    if (!r.ok?.clean || this.app.allWs().some((ws) => ws !== this && ws.ssh === this.ssh && ws.panes.some((p) => `${p.cwd()}/`.startsWith(`${dir}/`)))) return;
    const { ignored } = r.ok;
    if (!await ask({ title: `Remove the worktree ${basename(dir)}?`, text: `${ignored.length ? "Everything git keeps is committed, and the branch stays. But these are ignored by git, and would be gone for good:" : "Everything in it is committed. The branch stays; only the folder goes:"}\n${ignored.length ? `${ignored.slice(0, 8).join("\n")}${ignored.length > 8 ? `\nand ${ignored.length - 8} more` : ""}\n\nThe folder: ` : ""}${dir}`, ok: "Remove folder" })) return;
    const gone = await window.maeve.removeWorktree(dir, this.ssh);
    if (gone.error && this.app.cur) this.app.notify(this.app.cur.focused, "", `Couldn't remove ${dir}: ${gone.error}`);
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
    if (this.ssh) return /^(~|\/root|\/(home|Users)\/[^/]+)$/.test(cwd) ? "~" : basename(cwd);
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
export function panesIn(n) {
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
