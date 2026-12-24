// Maeve's window: sidebar of grouped workspaces, split terminal panes, notifications,
// agent status, and the usage panel.
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import { Workspace, panesIn } from "./workspace.js";
import { UsagePanel } from "./usage.js";
import { SystemPanel } from "./system.js";
import { vendorIcon, VENDORS } from "./vendors.js";
import { GROUP_COLORS, resolveColor, el, ago, basename } from "./util.js";
import { shortcuts, fullScreenKeys, pressed, numberKeys, IN_BROWSER } from "../shared/keys.js";
import { readHighlights } from "../shared/highlights.js";
import { oneLine } from "../shared/text.js";
import { readSite } from "../shared/tickets.js";
import { TestRuns, failing, testCommands } from "../shared/tests.js";
import { NAMES as COLOURS, readColour, readFolderColours, readStatusColours, statusColour } from "../shared/colours.js";
import { sameQuestion } from "../shared/question.js";
import { decide } from "../shared/claude-session.js";
import { addThemes, listThemes, getTheme, findTheme, readThemes, withMatch } from "./themes.js";
import { ThemePicker } from "./theme-picker.js";
import { ignoreOtherDrops } from "./drop.js";
import { answer } from "./control.js";
import { ask } from "./dialog.js";
import { paneState } from "./control.js";
import { pasteImage } from "./drop.js";
import { Mini, miniHeight } from "./mini.js";
import { Palette } from "./palette.js";
import { phoneDialog } from "./phone.js";
import { welcome } from "./welcome.js";
import { SearchPanel } from "./search.js";
import { copyMode } from "./copymode.js";
import { AlertsPanel, reply } from "./alerts.js";
import { ciMessage } from "../shared/land.js";
import { SettingsPanel } from "./settings-panel.js";
import { same } from "../shared/settings.js";
import { editorCommand } from "../shared/editor.js";

const api = window.maeve;

class Group {
  constructor(name, color = "blue", collapsed = false) {
    this.name = name; // null: the ungrouped section at the top, which has no header
    this.color = GROUP_COLORS[color] ? color : "blue";
    this.collapsed = !!collapsed;
    this.host = undefined; // where its new workspaces run: an ssh host, or null for here
    this.workspaces = [];
  }
}

const groupHead = (g) => ({ name: g.name, color: g.color, collapsed: g.collapsed, ...(g.host !== undefined ? { host: g.host } : {}) });

function savedWs(ws) {
  const d = {
    name: ws.name, layout: ws.serialize(), ...(ws.ssh ? { ssh: ws.ssh } : {}), ...(ws.color ? { color: ws.color } : {}),
    ...(ws.about ? { about: ws.about } : {}), ...(ws.pinned ? { pinned: true } : {}), ...(ws.muted ? { muted: true } : {}), ...(ws.notes ? { notes: ws.notes } : {}), ...(ws.theme ? { theme: ws.theme } : {}), ...(ws.icon ? { icon: ws.icon } : {}), ...(ws.notTickets?.length ? { notTickets: ws.notTickets } : {}),
  };
  if (ws.children.length) d.children = ws.children.map(savedWs);
  if (ws.collapsed) d.collapsed = true;
  return d;
}

/** Every terminal or other pane of a saved layout. */
function eachLeaf(n, fn) {
  if (n?.tabs) for (const t of n.tabs) eachLeaf(t.layout, fn);
  else if (n?.split) { eachLeaf(n.a, fn); eachLeaf(n.b, fn); }
  else if (n) fn(n);
}

/** An emoji, or up to two characters. */
function readIcon(text) {
  const all = [...new Intl.Segmenter().segment(String(text || "").trim())].map((s) => s.segment);
  if (!all.length || all[0] === "auto") return null;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(all[0]) ? all[0] : all.slice(0, 2).join("");
}

class App {
  async start() {
    this.env = await api.env();
    addThemes(this.env.themes);
    const mac = this.env.platform === "darwin";
    document.body.classList.add(mac ? "mac" : "linux");
    this.settingsState = await api.settings();
    this.settings = this.settingsState.values;
    this.highlights = readHighlights(this.settings.highlights).rules || [];
    this.font = this.fontFromSettings();
    this.fontScale = 1;
    this.groups = [new Group(null)];
    this.cur = null;
    this.notes = [];
    this.quitting = false;
    this.winFocused = document.hasFocus();
    this.panesById = new Map();
    this.links = new Map(); // ssh host -> its connection's state
    this.dragWs = null;
    this.editing = null;

    this.applyChrome();
    this.buildChrome();
    this.system = new SystemPanel(this.$system, {
      hosts: () => new Map(this.allWs().filter((ws) => ws.ssh).map((ws) => [ws.ssh, this.links.get(ws.ssh)?.state || "off"])),
      current: () => this.cur?.ssh || null,
    });
    this.$system.hidden = !this.settings["show-system"];
    this.usage = new UsagePanel(this.$usage, {
      setPeriod: (p) => this.changeSettings({ "usage-period": p }),
      vendors: () => this.settings["usage-vendors"],
      remote: () => this.allWs().some((ws) => ws.ssh),
    });
    this.$usage.hidden = !this.settings["show-usage"];
    this.wire();

    const saved = await api.loadSession();
    this.initTheme();
    if (!this.restore(saved)) {
      const start = this.env.openCwd || (this.env.cwd && this.env.cwd !== "/" ? this.env.cwd : this.env.home);
      this.newWorkspace({ cwd: start });
      if (this.env.welcome) welcome(this, start);
    } else if (this.env.openCwd) {
      this.newWorkspace({ cwd: this.env.openCwd, group: this.groups[0], root: true });
    }
    api.restored();
    setInterval(() => { this.save(); this.saveTexts(); this.tuckIn(); }, 30_000);
    api.onlyScreens([...this.panesById.keys()]);
    setInterval(() => this.refresh(), 1000);
  }

  // ------------------------------------------------------------ chrome
  buildChrome() {
    const btn = (icon, title, fn) => el("button.tool", { title, on: { click: () => { fn(); this.refocus(); } } }, svgIcon(icon));
    const mac = this.env.platform === "darwin";
    const k = (m, l) => (mac ? m : l);
    this.$list = el("div.ws-list");
    this.$usage = el("div.usage");
    this.$system = el("div.sys");
    this.$bellCount = el("span.bell-count");
    this.$bell = el("button.tool.bell", { title: `Notifications (${k("⌘⇧I", "Ctrl+Shift+I")})`, on: { click: () => this.toggleNotes() } },
      svgIcon("bell"), this.$bellCount);
    this.picker = new ThemePicker(this);
    this.palette = new Palette(this);
    this.everywhere = new SearchPanel(this);
    this.settingsPanel = new SettingsPanel(this);
    this.$title = el("div.title");
    this.$sidebar = el("aside.sidebar",
      el("div.side-top.drag",
        el("div.tools",
          btn("sidebar", `Toggle sidebar (${k("⌘⇧B", "Ctrl+Shift+B")})`, () => this.toggleSidebar()),
          btn("plus", `New workspace (${k("⌘T", "Ctrl+Shift+T")}; child workspace: ${k("⌥⌘T", "Ctrl+Shift+N")})`, () => this.newWorkspace()),
          btn("folder", `New group (${k("⌘⇧G", "Ctrl+Shift+G")})`, () => this.newGroup({ withWs: this.cur })))),
      this.$list,
      this.$system,
      this.$usage);
    this.$resizer = el("div.side-resizer");
    this.$stack = el("main.stack");
    this.$top = el("div.main-top.drag",
      el("div.tools.only-collapsed",
        btn("sidebar", "Show sidebar", () => this.toggleSidebar())),
      this.$title,
      el("div.tools",
        btn("split-right", `Split right (${k("⌘D", "Ctrl+Shift+D")})`, () => this.cur?.split("h")),
        btn("split-down", `Split down (${k("⌘⇧D", "Ctrl+Shift+E")})`, () => this.cur?.split("v")),
        btn("globe", `Browser (${k("⌘⇧L", "Ctrl+Shift+L")})`, () => this.openBrowser()),
        btn("diff", `Review changes (${k("⌘⇧J", "Ctrl+Shift+J")})`, () => this.reviewChanges()),
        btn("folder-tree", `Files (${k("⌘⇧E", "Ctrl+Shift+Alt+E")})`, () => this.openFiles()),
        btn("palette", `Themes (${k("⌘⇧K", "Ctrl+Shift+K")})`, () => this.picker.open()),
        btn("gear", `Settings (${k("⌘,", "Ctrl+Shift+,")})`, () => this.settingsPanel.open()),
        this.$bell));
    this.$notes = el("div.notes-panel", { role: "dialog", "aria-label": "Notifications" });
    this.alerts = new AlertsPanel(this, this.$notes);
    this.$preview = el("div.preview");
    document.body.append(this.$sidebar, this.$resizer, el("div.main", this.$top, this.$stack, this.$foot = el("div.foot", { hidden: true })), this.$notes, this.$preview);

    this.$stack.addEventListener("wheel", (e) => this.swiped(e), { passive: true });
    // the menu's shortcuts go by the letter: on a Cyrillic or Korean keyboard there is none
    window.addEventListener("keydown", (e) => {
      if (e.key.length !== 1 || e.key <= "\x7f") return;
      const hit = [...this.keyOf].find(([, key]) => pressed(e, key));
      if (!hit || (hit[0] !== "copy" && this.cur?.focused?.fullScreen && this.passKeys.some((k) => pressed(e, k)))) return;
      e.preventDefault();
      e.stopPropagation();
      this.command(hit[0]);
    }, true);
    this.$list.addEventListener("scroll", () => this.drawMinis(), { passive: true });
    this.$list.addEventListener("mouseleave", () => this.hidePreview());
    this.$list.addEventListener("dragover", (e) => {
      if (this.dragWs && e.target === this.$list) e.preventDefault();
    });
    this.$list.addEventListener("drop", (e) => {
      if (this.dragWs && e.target === this.$list) {
        e.preventDefault();
        this.placeWs(this.dragWs, { group: this.groups[0] });
      }
    });
    this.$resizer.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.$resizer.setPointerCapture(e.pointerId);
      const move = (ev) => this.setSidebarWidth(document.body.classList.contains("at-right") ? innerWidth - ev.clientX : ev.clientX);
      const up = () => {
        this.$resizer.removeEventListener("pointermove", move);
        this.$resizer.removeEventListener("pointerup", up);
        this.saveSoon();
      };
      this.$resizer.addEventListener("pointermove", move);
      this.$resizer.addEventListener("pointerup", up);
    });
    document.addEventListener("pointerdown", (e) => {
      if (!this.$notes.contains(e.target) && !this.$bell.contains(e.target)) this.alerts.close();
    });
  }

  setSidebarWidth(w) {
    this.sidebarWidth = Math.max(180, Math.min(520, Math.round(w)));
    document.documentElement.style.setProperty("--sidebar-w", `${this.sidebarWidth}px`);
  }

  toggleSidebar(show) {
    const hidden = show === undefined ? !document.body.classList.contains("no-sidebar") : !show;
    document.body.classList.toggle("no-sidebar", hidden);
    requestAnimationFrame(() => this.cur?.panes.forEach((p) => p.refit()));
  }

  // ------------------------------------------------------------ wiring
  wire() {
    ignoreOtherDrops(this);
    api.onData((id, data, replay) => this.panesById.get(id)?.output(data, replay));
    api.onRemote((host, state) => {
      this.links.set(host, state);
      for (const ws of this.allWs()) if (ws.ssh === host) for (const p of ws.panes) p.remoteState?.(state);
      this.refreshSoon();
    });
    window.addEventListener("online", () => api.remoteRetry());
    api.onAdopt((groups, archived) => this.adopt(groups, archived));
    api.onRequest(async (n, msg) => {
      api.reply(n, await answer(this, msg));
      this.refresh();
    });
    api.onExit((id) => {
      const p = this.panesById.get(id);
      if (p && !this.quitting) p.ws.closePane(p);
    });
    api.onStarted((id, info) => {
      this.panesById.get(id)?.started(info);
      this.refreshSoon();
    });
    api.onGuest((id, cols, rows) => this.panesById.get(id)?.guest(cols, rows));
    api.onMessage((msg) => this.onMessage(msg));
    api.onProcs((info) => this.onProcs(info));
    api.onSystem((data) => this.system.update(data));
    api.onHostSystem((host, data) => this.system.update(data, host));
    api.onUsage((data) => this.usage.update(data));
    api.onSettings((st) => { this.applySettings(st); this.settingsPanel.refresh(); });
    api.onCertificate((id, cert) => {
      for (const p of this.panesById.values()) if (p.kind === "browser" && p.pageId() === id) p.certificate = cert;
    });
    api.onSound((url) => new Audio(url).play().catch((e) => console.error("maeve: sound-file:", e.message)));
    api.onCommand((cmd, arg) => this.command(cmd, arg));
    api.onFocusPane((id) => {
      const p = this.panesById.get(id);
      if (p) this.focusPane(p);
    });
    api.onWindowFocus((focused) => {
      this.winFocused = focused;
      const p = this.cur?.focused;
      if (focused && p?.hasFocus()) this.markRead(p);
    });
    api.onSaveRequest(() => {
      const data = this.serialize();
      this.saveTexts();
      this.quitting = true;
      api.finalSession(data);
    });
  }

  registerPane(p) {
    this.tell("pane-opened", p, { kind: p.kind || "terminal" });
    this.panesById.set(p.id, p);
  }

  forgetPane(p) {
    this.tell("pane-closed", p);
    this.panesById.delete(p.id);
    this.notes = this.notes.filter((n) => n.pane !== p);
  }

  // ------------------------------------------------------------ session
  serialize() {
    const all = this.allWs();
    return {
      version: 1,
      selected: Math.max(0, all.indexOf(this.cur)),
      sidebar_width: this.sidebarWidth,
      sidebar_visible: !document.body.classList.contains("no-sidebar"),
      font_scale: this.fontScale,
      ...(this.archived?.length ? { archived: this.archived } : {}),
      theme: { bg: this.theme.vars["--bg"] }, // for the window, before the settings are read
      groups: this.groups.map((g) => ({ ...groupHead(g), workspaces: g.workspaces.map(savedWs) })),
    };
  }

  save() {
    if (!this.quitting) api.saveSession(this.serialize());
  }

  saveTexts() {
    if (this.settings["restore-text"]) for (const p of this.panesById.values()) p.saveText?.();
  }

  /** Put agents to sleep that nobody has looked at for as long as the setting says. */
  tuckIn() {
    const after = this.settings["sleep-agents-after"] * 60_000;
    if (!after) return;
    for (const p of this.panesById.values()) {
      if (p.ws === this.cur || p.unreadAt) p.seenAt = Date.now();
      if (Date.now() - Math.max(p.seenAt || 0, p.lastOutput) > after) p.sleep?.();
    }
  }

  saveSoon() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => this.save(), 400);
  }

  restore(data) {
    this.setSidebarWidth(data?.sidebar_width || 250);
    this.archived = data?.archived || [];
    if (!data || !(data.groups || []).some((g) => (g.workspaces || []).length)) return false;
    this.fontScale = Number(data.font_scale) || 1;
    this.toggleSidebar(data.sidebar_visible !== false);
    this.loadGroups(data.groups);
    const all = this.allWs();
    if (!all.length) return false;
    this.select(all[Math.min(Number(data.selected) || 0, all.length - 1)]);
    // panes in other workspaces start too, hidden, so their agents come back
    for (const ws of all) this.mountWs(ws);
    return true;
  }

  /** Workspaces from saved groups. join: into groups of the same name that are here. */
  loadGroups(groups, join = false) {
    const got = [];
    for (const gd of groups) {
      let g = this.groups[0];
      if (gd.name != null) {
        g = join && this.groups.find((x) => x.name === gd.name);
        if (!g) {
          g = new Group(gd.name, gd.color, gd.collapsed);
          if (gd.host !== undefined) g.host = gd.host;
          this.groups.push(g);
        }
      }
      const load = (wd, parent) => {
        let ws = null;
        try {
          ws = this.addWs(new Workspace(this, { layout: wd.layout, name: wd.name, ssh: wd.ssh, theme: findTheme(wd.theme) }), g, { parent });
          got.push(ws);
          ws.collapsed = !!wd.collapsed;
          ws.color = readColour(wd.color);
          ws.about = String(wd.about || "");
          ws.pinned = !!wd.pinned;
          ws.muted = !!wd.muted;
          ws.icon = readIcon(wd.icon);
          ws.notTickets = Array.isArray(wd.notTickets) ? wd.notTickets.map(String) : [];
          ws.notes = String(wd.notes || "");
          ws.panes.find((p) => p.kind === "notes")?.show();
        } catch (e) {
          console.error("maeve: could not restore a workspace", e);
        }
        // a child whose parent failed to load moves up a level
        for (const cd of wd.children || []) load(cd, ws || parent);
      };
      for (const wd of gd.workspaces || []) load(wd, null);
    }
    return got;
  }

  // ------------------------------------------------------------ windows
  /** Workspaces another window had. */
  adopt(groups, archived = []) {
    this.archived = [...(this.archived || []), ...archived];
    const got = this.loadGroups(groups, true);
    for (const ws of got) this.mountWs(ws);
    if (got.length === 1) this.select(got[0]);
    this.refresh(true);
    this.saveSoon();
  }

  /** Hand a workspace, with its children, to another window; without `to`, to a new one. */
  moveToWindow(ws, to = null) {
    const all = flatTree([ws]);
    if (all.some((w) => w.panes.some((p) => p.dirty))) return this.notify(ws.focused, "", "Save the file open in it first");
    if (to === null && all.length === this.allWs().length) return; // it has this one to itself
    const data = [{ ...groupHead(ws.group), collapsed: false, workspaces: [savedWs(ws)] }];
    for (const w of all.reverse()) {
      for (const p of [...w.panes]) {
        this.forgetPane(p);
        p.dispose(); // the terminal itself runs on
      }
      this.removeWorkspace(w, true);
    }
    api.moveToWindow(to, data);
    if (!this.allWs().length) api.closeWindow();
  }

  // ------------------------------------------------------------ workspaces
  /** Every workspace, in sidebar order (each one followed by its subtree). */
  allWs() {
    return this.groups.flatMap((g) => flatTree(g.workspaces));
  }

  /** The list a workspace sits in: its parent's children, or its group's top level. */
  siblings(ws) {
    return ws.parent ? ws.parent.children : ws.group.workspaces;
  }

  depth(ws) {
    let d = 0;
    for (let p = ws.parent; p; p = p.parent) d++;
    return d;
  }

  isInside(ws, ancestor) {
    for (let p = ws; p; p = p.parent) if (p === ancestor) return true;
    return false;
  }

  /** Put ws (with its subtree) into a tree: as a child of parent, or at the top level of
   * group; after the sibling `after`, or at the end. */
  addWs(ws, group, { parent = null, after = null } = {}) {
    ws.parent = parent;
    setGroup(ws, parent ? parent.group : group);
    const lst = this.siblings(ws);
    const i = after ? lst.indexOf(after) : -1;
    if (i >= 0) lst.splice(i + 1, 0, ws);
    else lst.push(ws);
    if (!ws.el.isConnected) {
      for (const p of ws.panes) this.registerPane(p);
      this.$stack.append(ws.el);
    }
    return ws;
  }

  detach(ws) {
    const lst = this.siblings(ws);
    lst.splice(lst.indexOf(ws), 1);
    ws.parent = null;
  }

  /** Start a workspace's terminals. Hidden workspaces measure 0x0, so they are laid
   * out offscreen first to get a sensible size, then hidden again. */
  mountWs(ws) {
    if (ws.mounted) return;
    ws.mounted = true;
    const hidden = ws !== this.cur;
    if (hidden) ws.el.classList.add("measuring");
    ws.attach();
    if (hidden) requestAnimationFrame(() => ws.el.classList.remove("measuring"));
  }

  /** A new workspace. With parent: the last child of parent (opened from it, like a
   * link opened from a tab). Otherwise next to the current one, unless group or root
   * says to start at the top level of a group. */
  newWorkspace({ cwd, group, name, run, ssh, url, parent = null, root = false, select = true } = {}) {
    // where it runs: said, or its parent's place, or its group's, or that of the one in view
    if (cwd == null && ssh === undefined) {
      const into = parent ? null : group || (root ? null : this.cur?.group);
      const from = parent || (into?.host === undefined && this.settings["new-workspace-directory"] === "current" && !root ? this.cur : null);
      ssh = (from ? from.ssh : into?.host) || null;
      if (from?.ssh) cwd = from.focused?.cwd();
    }
    if (cwd == null && !ssh) {
      // a child always starts where its parent is
      const always = !parent && this.settings["new-workspace-folder"]?.replace(/^~(?=\/|$)/, this.env.home);
      const from = parent || (this.settings["new-workspace-directory"] === "current" ? this.cur : null);
      cwd = always || (!from?.ssh && from?.focused?.cwd()) || this.env.home;
    }
    const ws = new Workspace(this, { cwd, name, run, ssh, url });
    const cur = this.cur;
    if (parent) {
      parent.collapsed = false;
      this.addWs(ws, null, { parent });
    } else if (!group && !root && cur) {
      this.addWs(ws, cur.group, { parent: cur.parent, after: cur });
    } else {
      group = group || this.groups[0];
      this.addWs(ws, group, { after: cur && !cur.parent && cur.group === group ? cur : null });
    }
    if (select) this.select(ws);
    else {
      this.mountWs(ws);
      this.refresh();
    }
    this.saveSoon();
    return ws;
  }

  removeWorkspace(ws, moving = false) {
    const order = this.allWs();
    const idx = order.indexOf(ws);
    // its children move up a level, into its place
    const lst = this.siblings(ws);
    const at = lst.indexOf(ws);
    for (const c of ws.children) c.parent = ws.parent;
    lst.splice(at, 1, ...ws.children);
    ws.children = [];
    ws.el.remove();
    if (ws.group.closing && !ws.group.workspaces.length) this.groups = this.groups.filter((g) => g !== ws.group);
    const rest = this.allWs();
    if (!rest.length) {
      if (!moving) api.closeWindow(); // the last shell exited: quit, like closing the window
      return;
    }
    if (this.cur === ws) this.select(rest[Math.min(idx, rest.length - 1)]);
    this.refresh();
    this.saveSoon();
  }

  select(ws) {
    if (!ws) return;
    if (ws.group.collapsed) ws.group.collapsed = false;
    for (let p = ws.parent; p; p = p.parent) p.collapsed = false;
    const prev = this.cur;
    if (prev && prev !== ws) this.before = prev;
    this.cur = ws;
    for (const w of this.allWs()) w.el.classList.toggle("current", w === ws);
    this.mountWs(ws);
    requestAnimationFrame(() => {
      for (const p of ws.panes) p.refit();
      (ws.focused || ws.panes[0])?.focus();
    });
    if (prev !== ws) {
      this.refresh();
      if (prev?.ssh !== ws.ssh) this.system.render();
    }
  }

  step(d) {
    const order = this.allWs();
    const i = order.indexOf(this.cur);
    if (i >= 0) this.select(order[(i + d + order.length) % order.length]);
  }

  /** Move ws (and its subtree) past its neighbouring sibling. */
  moveWs(ws, delta) {
    const lst = this.siblings(ws);
    const i = lst.indexOf(ws);
    const j = i + delta;
    if (j >= 0 && j < lst.length) {
      [lst[i], lst[j]] = [lst[j], lst[i]];
    } else if (ws.parent) {
      return;
    } else {
      // past the end of its group: hop into the neighbouring group
      const gi = this.groups.indexOf(ws.group) + (delta > 0 ? 1 : -1);
      if (gi < 0 || gi >= this.groups.length) return;
      const target = this.groups[gi];
      lst.splice(i, 1);
      if (delta > 0) target.workspaces.unshift(ws);
      else target.workspaces.push(ws);
      setGroup(ws, target);
      target.collapsed = false;
    }
    this.refresh();
    this.saveSoon();
  }

  /** Make ws the last child of the sibling above it. */
  indent(ws) {
    const lst = this.siblings(ws);
    const i = lst.indexOf(ws);
    if (i < 1) return;
    this.placeWs(ws, { into: lst[i - 1] });
  }

  /** Move ws up a level, to just after its parent. */
  outdent(ws) {
    if (!ws.parent) return;
    this.placeWs(ws, { target: ws.parent, after: true });
  }

  /** Move ws with its subtree: into another workspace (as its last child), next to a
   * target workspace (before it, or after it with after), or to the end of a group. */
  placeWs(ws, { into = null, target = null, after = false, group = null } = {}) {
    this.dragWs = null;
    const dest = into || target;
    if (dest && this.isInside(dest, ws)) return this.refresh(true); // not into its own subtree
    this.detach(ws);
    if (into) {
      into.collapsed = false;
      this.addWs(ws, null, { parent: into });
    } else if (target) {
      ws.parent = target.parent;
      setGroup(ws, target.group);
      const lst = this.siblings(target);
      lst.splice(lst.indexOf(target) + (after ? 1 : 0), 0, ws);
    } else {
      this.addWs(ws, group || this.groups[0]);
    }
    ws.group.collapsed = false;
    this.refresh(true);
    this.saveSoon();
  }

  toggleSubtree(ws) {
    if (!ws.children.length) return;
    ws.collapsed = !ws.collapsed;
    // the current workspace can't stay hidden inside a folded subtree
    if (ws.collapsed && this.cur !== ws && this.isInside(this.cur, ws)) this.select(ws);
    this.refresh();
    this.saveSoon();
  }

  // ------------------------------------------------------------ groups
  newGroup({ name, withWs, color } = {}) {
    const used = new Set(this.groups.filter((g) => g.name != null).map((g) => g.color));
    color = color || Object.keys(GROUP_COLORS).find((c) => !used.has(c)) || "blue";
    const g = new Group(name || `Group ${this.groups.length}`, color);
    this.groups.push(g);
    if (withWs) this.placeWs(withWs, { group: g });
    else this.refresh();
    if (!name) requestAnimationFrame(() => this.startRename({ group: g }));
    this.saveSoon();
    return g;
  }

  findGroup(name) {
    return this.groups.find((g) => g.name != null && g.name.toLowerCase() === name.toLowerCase())
      || this.newGroup({ name });
  }

  deleteGroup(g) {
    for (const ws of g.workspaces) {
      setGroup(ws, this.groups[0]);
      this.groups[0].workspaces.push(ws);
    }
    this.groups = this.groups.filter((x) => x !== g);
    this.refresh();
    this.saveSoon();
  }

  moveGroup(g, delta) {
    const i = this.groups.indexOf(g);
    const j = i + delta;
    if (j >= 1 && j < this.groups.length) { // index 0 is the ungrouped section
      [this.groups[i], this.groups[j]] = [this.groups[j], this.groups[i]];
      this.refresh();
      this.saveSoon();
    }
  }

  // ------------------------------------------------------------ menus
  async wsMenu(ws) {
    const windows = await api.windows();
    const fixer = this.readyAgent(ws);
    const items = [
      { id: "rename", label: "Rename…" },
      { id: "new", label: "New Workspace Here" },
      { id: "child", label: "New Child Workspace" },
      { label: "Colour", submenu: [{ id: "color:", label: `${ws.color ? "" : "✓ "}Automatic` }, ...COLOURS.map((c) => ({ id: `color:${c}`, label: (c === ws.color ? "✓ " : "") + c[0].toUpperCase() + c.slice(1) }))] },
      { id: "icon", label: "Icon…" },
      { id: "theme", label: "Theme…" },
      { id: "about", label: ws.about ? "Change Description…" : "Add Description…" },
      { id: "pin", label: ws.pinned ? "Unpin" : "Pin to the Top" },
      { id: "mute", label: ws.muted ? "Unmute Notifications" : "Mute Notifications" },
      null,
      { id: "up", label: "Move Up" },
      { id: "down", label: "Move Down" },
      ...(this.siblings(ws).indexOf(ws) > 0 ? [{ id: "indent", label: "Indent (Make Child of Above)" }] : []),
      ...(ws.parent ? [{ id: "outdent", label: "Outdent" }] : []),
      ...(ws.children.length ? [{ id: "toggle", label: ws.collapsed ? "Expand Children" : "Collapse Children" }] : []),
      ...(ws.group.name != null ? [{ id: "group:0", label: "Remove from Group" }] : []),
      {
        label: "Move to Group", submenu: [
          ...this.groups.filter((g) => g !== ws.group && g.name != null).map((g) => ({ id: `group:${this.groups.indexOf(g)}`, label: g.name })),
          null,
          { id: "newgroup", label: "New Group…" },
        ],
      },
      {
        label: "Move to Window", submenu: [
          ...windows.map((w) => ({ id: `window:${w.id}`, label: w.title })),
          { id: "window:", label: "New Window", enabled: this.allWs().length > flatTree([ws]).length },
        ],
      },
      null,
      ...(this.failingTests(ws) ? [{ id: "tests", label: "Forget the Failing Tests" }] : []),
      ...(ws.ci ? [{ id: "ci", label: "Open CI Run in Browser" }] : []),
      ...(ws.ci?.state === "failed" ? [{ id: "fix-ci", label: fixer ? `Send CI Failure to ${this.agentName(fixer)}` : "Send CI Failure to an Agent (none is ready)", enabled: !!fixer && !ws.fixing }] : []),
      { id: "read", label: "Mark Read" },
      { id: "archive", label: "Archive" },
      { id: "close", label: "Close Workspace" },
    ];
    const id = await api.popupMenu(items);
    if (!id) return;
    if (id === "rename") this.startRename({ ws });
    else if (id === "icon") this.askIcon(ws);
    else if (id === "theme") this.askTheme(ws);
    else if (id === "new") { this.select(ws); this.newWorkspace(); }
    else if (id === "child") this.newWorkspace({ parent: ws });
    else if (id === "archive") return this.archive(ws);
    else if (id.startsWith("color:")) this.style(ws, { color: id.slice(6) });
    else if (id === "about") {
      const text = await ask({ title: "Description", text: `For ${ws.displayName()}, shown in the sidebar`, value: ws.about, input: true, empty: true, ok: "Save" });
      if (text != null) this.style(ws, { about: text });
    } else if (id === "pin") this.style(ws, { pinned: !ws.pinned });
    else if (id === "mute") this.style(ws, { muted: !ws.muted });
    else if (id === "indent") this.indent(ws);
    else if (id === "outdent") this.outdent(ws);
    else if (id === "toggle") this.toggleSubtree(ws);
    else if (id === "up") this.moveWs(ws, -1);
    else if (id === "down") this.moveWs(ws, 1);
    else if (id === "newgroup") this.newGroup({ withWs: ws });
    else if (id.startsWith("window:")) this.moveToWindow(ws, id === "window:" ? null : +id.slice(7));
    else if (id.startsWith("group:")) this.placeWs(ws, { group: this.groups[+id.slice(6)] });
    else if (id === "read") ws.panes.forEach((p) => this.markRead(p));
    else if (id === "tests") {
      ws.testsForgotten = Date.now();
      this.refresh(true);
    } else if (id === "fix-ci") this.fixCI(ws, fixer).catch((e) => this.notify(fixer, "CI failure not sent", e.message));
    else if (id === "ci") ws.ci && api.openExternal(ws.ci.url);
    else if (id === "close") this.closeWs(ws);
  }

  /** Change a workspace's colour, description, pin, or whether it is muted. */
  style(ws, { color, about, pinned, muted, theme, icon }) {
    if (theme !== undefined) {
      const name = !theme || theme === "auto" ? null : findTheme(theme);
      if (theme && theme !== "auto" && !name) throw new Error(`no theme is called "${theme}" (see: maeve theme list)`);
      ws.theme = name;
      for (const p of ws.panes) p.setTheme?.();
    }
    if (icon !== undefined) ws.icon = readIcon(icon);
    if (muted !== undefined) {
      ws.muted = muted;
      if (muted) ws.panes.forEach((p) => this.markRead(p));
    }
    if (color !== undefined) ws.color = readColour(color);
    if (about !== undefined) ws.about = about.trim();
    if (pinned !== undefined && pinned !== ws.pinned) {
      ws.pinned = pinned;
      const list = this.siblings(ws);
      list.splice(list.indexOf(ws), 1);
      const at = list.findIndex((x) => !x.pinned);
      list.splice(at < 0 ? list.length : at, 0, ws);
    }
    this.refresh(true);
    this.saveSoon();
  }

  async groupMenu(g) {
    const hosts = await this.knownHosts();
    const items = [
      { id: "rename", label: "Rename…" },
      { label: "Colour", submenu: Object.keys(GROUP_COLORS).map((c) => ({ id: `color:${c}`, label: (c === g.color ? "✓ " : "") + c[0].toUpperCase() + c.slice(1) })) },
      null,
      { id: "new", label: g.host ? `New Workspace on ${g.host}` : "New Workspace in Group" },
      { label: "New Workspaces Run On", submenu: [
        { id: "host:", label: `${g.host === undefined ? "✓ " : ""}The Same as the Current One` },
        { id: "host:-", label: `${g.host === null ? "✓ " : ""}This Computer` },
        ...hosts.map((h) => ({ id: `host:${h}`, label: `${g.host === h ? "✓ " : ""}${h}` })),
      ] },
      { id: "toggle", label: g.collapsed ? "Expand" : "Collapse" },
      { id: "read", label: "Mark All Read" },
      null,
      { id: "up", label: "Move Group Up" },
      { id: "down", label: "Move Group Down" },
      { id: "ungroup", label: "Ungroup (Keep Workspaces)" },
      { id: "close", label: "Close Group" },
    ];
    const id = await api.popupMenu(items);
    if (!id) return;
    if (id === "rename") this.startRename({ group: g });
    else if (id.startsWith("color:")) g.color = id.slice(6);
    else if (id.startsWith("host:")) g.host = id === "host:-" ? null : id.slice(5) || undefined;
    else if (id === "new") this.newWorkspace({ group: g, root: true });
    else if (id === "toggle") g.collapsed = !g.collapsed;
    else if (id === "read") flatTree(g.workspaces).forEach((ws) => ws.panes.forEach((p) => this.markRead(p)));
    else if (id === "up") this.moveGroup(g, -1);
    else if (id === "down") this.moveGroup(g, 1);
    else if (id === "ungroup") this.deleteGroup(g);
    else if (id === "close") return this.closeGroup(g);
    this.refresh();
    this.saveSoon();
  }

  startRename(target) {
    this.editing = target;
    this.refresh(true);
  }

  finishRename(text) {
    const t = this.editing;
    this.editing = null;
    if (t?.ws) t.ws.name = text || null;
    if (t?.group && text) t.group.name = text;
    this.refresh(true);
    this.saveSoon();
    this.refocus();
  }

  // ------------------------------------------------------------ notifications
  /** For `maeve events`. */
  tell(event, p, more = {}) {
    api.event({ event, workspace: p?.ws?.displayName(), pane: p?.id, ...more });
  }

  /** missed: when it happened, if that was while Maeve was closed. finished: an agent is
   * done, and doesn't need anything. */
  notify(pane, title, body, missed = 0, finished = false) {
    const ws = pane.ws;
    if (ws.muted || (finished && !this.settings["notify-when-finished"])) return this.refresh();
    ws.note = body;
    this.tell("notification", pane, { title, body });
    const seeing = !missed && this.winFocused && this.cur === ws && pane.hasFocus();
    if (!seeing) {
      pane.unreadAt = missed || Date.now();
      pane.el.classList.add("unread");
      this.notes.unshift({ pane, title, body, t: pane.unreadAt, read: false });
      this.notes.length = Math.min(this.notes.length, 200);
      if (!this.winFocused && !missed) api.notify({ title: title || ws.displayName(), body: `${ws.displayName()}: ${body}`, paneId: pane.id });
    }
    this.refresh();
  }

  markRead(pane) {
    if (pane.unreadAt) this.tell("read", pane);
    if (pane.unreadAt) {
      pane.unreadAt = 0;
      pane.el.classList.remove("unread");
    }
    for (const n of this.notes) if (n.pane === pane) n.read = true;
    this.refresh();
  }

  toggleUnread(p) {
    if (p.unreadAt) return this.markRead(p);
    p.unreadAt = Date.now();
    p.el.classList.add("unread");
    this.refresh();
  }

  onPaneFocus(p) {
    p.ws.focused = p;
    p.ws.grow(p);
    if (this.cur !== p.ws) this.select(p.ws);
    this.markRead(p);
  }

  focusPane(p) {
    p.ws.focused = p;
    this.select(p.ws);
    requestAnimationFrame(() => p.focus());
  }

  async askIcon(ws) {
    const text = await ask({ title: "Icon", text: `An emoji or letter before ${ws.displayName()} in the sidebar`, value: ws.icon || "", input: true, empty: true, ok: "Save" });
    if (text != null) this.style(ws, { icon: text });
  }

  async askTheme(ws) {
    for (let value = ws.theme || ""; ;) {
      value = await ask({ title: "Theme", text: `For the terminals in ${ws.displayName()}. Leave it empty for the same as everywhere.`, value, input: true, empty: true, suggest: listThemes().map((t) => t.name), ok: "Use" });
      if (value == null) return;
      if (!value.trim() || findTheme(value.trim())) return this.style(ws, { theme: value.trim() });
    }
  }

  async fileMenu(path, ws) {
    const id = await api.popupMenu([{ id: "open", label: "Open" }, ...(ws.ssh ? [] : [{ id: "reveal", label: "Show in the File Manager" }]), { id: "path", label: "Copy Its Path" }]);
    if (id === "open") this.openPath(path, 0, ws);
    else if (id === "reveal") api.reveal(path);
    else if (id === "path") navigator.clipboard.writeText(path);
  }

  /** Two fingers sideways on a touchpad: one step for each swipe. */
  swiped(e) {
    const what = this.settings.swipe;
    if (what === "off" || e.shiftKey || e.ctrlKey || Math.abs(e.deltaX) < 2 * Math.abs(e.deltaY)) return;
    for (let n = e.target; n && n !== document.body; n = n.parentElement) if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return;
    const now = Date.now();
    if (now - (this.swipeAt || 0) > 250) Object.assign(this, { swipeSum: 0, swipeDone: false });
    this.swipeAt = now;
    if (this.swipeDone) return;
    this.swipeSum += e.deltaX;
    if (Math.abs(this.swipeSum) < 120) return;
    this.swipeDone = true;
    const d = Math.sign(this.swipeSum);
    if (what === "workspaces") this.step(d);
    else if (this.cur?.tabs.length > 1) this.command(d > 0 ? "next-tab" : "prev-tab");
  }

  jumpToUnread() {
    let latest = null;
    for (const ws of this.allWs()) for (const p of ws.panes) if (p.unreadAt && (!latest || p.unreadAt > latest.unreadAt)) latest = p;
    if (latest) this.focusPane(latest);
  }

  toggleNotes() {
    if (this.alerts.isOpen) {
      this.alerts.close();
      this.refocus();
      return;
    }
    this.picker.close(true);
    this.alerts.open();
  }

  // ------------------------------------------------------------ messages from the socket
  /** The pane a message is about. A Claude hook's message names its session too: the pane
   * that has that session wins, since a reattached session still reports the pane id it
   * was started in. */
  paneOf(msg) {
    if (typeof msg.session_id === "string" && msg.session_id) {
      for (const p of this.panesById.values()) if (p.claude === msg.session_id) return p;
    }
    return this.panesById.get(msg.surface);
  }

  onMessage(msg) {
    const p = this.paneOf(msg);
    switch (msg.cmd) {
      case "notify":
        if (p) this.notify(p, String(msg.title || ""), String(msg.body || ""), msg.missed, !!msg.finished);
        break;
      case "claude-session":
        if (p && msg.cwd && !p.ws.ssh) api.agentDir(p.id, String(msg.cwd));
        if (p) this.claudeSession(p, msg);
        break;
      case "rename":
        if (p) {
          p.ws.name = String(msg.name || "") || null;
          this.saveSoon();
        }
        break;
      case "set-status":
        if (p && msg.key && msg.value) {
          p.status[String(msg.key)] = {
            value: String(msg.value).slice(0, 40), icon: msg.icon, color: msg.color,
            priority: parseInt(msg.priority, 10) || 0, owner: msg.owner,
          };
          this.tell("status", p, { key: String(msg.key), value: String(msg.value) });
        }
        break;
      case "clear-status":
        if (p) delete p.status[String(msg.key)];
        break;
      case "set-progress":
        if (p && Number.isFinite(+msg.value)) p.ws.progress = { value: +msg.value, label: String(msg.label || "") };
        break;
      case "clear-progress":
        if (p) p.ws.progress = null;
        break;
      case "theme":
        this.themeMessage(msg);
        return;
      default:
        return;
    }
    this.refresh();
  }

  claudeSession(p, msg) {
    const r = decide(p.claude, { sid: msg.session_id, ended: !!msg.ended, reason: msg.reason, transcript: !!msg.transcript }, this.quitting);
    if (r.note) api.claudeLog(`pane=${p.id} sid=${String(msg.session_id).slice(0, 8)} ${r.note}`);
    if (r.changed) {
      p.claude = r.next;
      this.save();
    }
  }

  onProcs(info) {
    const git = info.__git;
    for (const [id, x] of Object.entries(info)) {
      const p = this.panesById.get(id);
      if (!p) continue;
      p.fg = x.fg;
      p.procs = x.procs || [];
      p.vendors = x.vendors || [];
      p.other = x.other || null; // the name of an agent without a logo here
      if (x.cwd) p.curCwd = x.cwd;
      if (x.ports) p.ports = x.ports;
      if (x.codex !== undefined) p.codex = x.codex;
      if (git && id in git) p.git = git[id];
      // what the agent says it's doing, in its own word (Nucleating, Working, ...)
      p.activityWord = p.vendors.length ? p.activity() : null;
      this.checkTests(p);
      if (p.vendors.length) this.checkQuestion(p);
      else p.asking = null;
      // an agent whose hooks we don't get: when its spinner has been gone for a while, it's done
      if (x.turn) this.codexTurn(p, x.turn);
      else if (p.activityWord) {
        p.workingSince ||= Date.now();
        p.workedAt = Date.now();
      } else if (p.workedAt && Date.now() - p.workedAt > 5000) {
        const quiet = !this.hooked(p) && !p.asking && p.vendors.length && p.workedAt - p.workingSince > 3000
          && !this.notes.some((n) => n.pane === p && n.t > p.workedAt - 3000);
        p.workedAt = p.workingSince = 0;
        if (quiet) this.finished(p, "Finished, ready for more");
      }
      this.seenStatus(p, x.turn);
      // an agent that died without telling us leaves no stale pill
      for (const [k, st] of Object.entries(p.status)) if (st.owner && !p.procs.includes(st.owner)) delete p.status[k];
    }
    for (const ws of this.allWs()) {
      ws.ports = [...new Map(ws.panes.flatMap((p) => p.ports || []).map((x) => [x.port, x])).values()].sort((a, b) => a.port - b.port);
      const g = ws.focused?.git || ws.panes.find((p) => p.git)?.git;
      ws.branch = g?.branch || null;
      ws.pr = g?.pr || null;
      ws.ci = g?.ci || null;
    }
    this.lookForTickets();
    this.refresh();
  }

  /** The last command in a terminal: were it tests, how did they go? */
  checkTests(p) {
    const m = p.marks?.alive().findLast((x) => x.output);
    if (!m?.end || p.testsAt === m) return;
    p.testsAt = m;
    const { command, output, code } = p.marks.read(m);
    if (testCommands(command).length) (p.testRuns ||= new TestRuns()).add(command, output, code);
  }

  /** The tests that fail here, or null: CI that failed is worse, and says so instead. */
  failingTests(ws) {
    if (!this.settings["show-tests"] || (this.settings["show-ci"] && ws.ci?.state === "failed")) return null;
    const runs = ws.panes.flatMap((p) => [...(p.agentRuns || []), ...(p.testRuns?.list() || [])]);
    return failing(runs, Date.now(), Math.max(ws.testsForgotten || 0, ws.ci?.state === "passed" ? ws.ci.at : 0));
  }

  testsLine(ws, { core, count, t }) {
    return el("div.ws-ci.tests-failed", { title: `${core}\n${ago(t)}. Goes away when they pass.` },
      el("span.ci-icon", { text: "▲" }),
      el("span.ci-text", {
        text: `Tests failing locally${count ? ` · ${count}` : ""} · ${core}`,
        on: {
          click: (e) => {
            e.stopPropagation();
            const p = ws.panes.find((x) => [...(x.agentRuns || []), ...(x.testRuns?.list() || [])].some((r) => r.core === core && r.t === t));
            if (p) this.focusPane(p);
          },
          dblclick: (e) => e.stopPropagation(),
        },
      }));
  }

  /** Ask what the agents' logs say, every few seconds: the tickets they are about, and the
   * tests that were run. */
  async lookForTickets() {
    if (!(this.settings["show-tickets"] || this.settings["show-tests"]) || this.lookingForTickets || Date.now() - (this.ticketsAt || 0) < 4000) return;
    // one whose agent is gone keeps what was found
    const panes = [...this.panesById.values()].filter((p) => p.term && p.vendors.length);
    if (!panes.length) return;
    this.lookingForTickets = true;
    this.ticketsAt = Date.now();
    const own = (p) => !p.ws.ssh && ((p.vendors.includes("claude") && p.claude) || (p.vendors.includes("codex") && p.codex));
    const found = await api.tickets(panes.map((p) => ({
      id: p.id, claude: p.vendors.includes("claude") && !p.ws.ssh ? p.claude : null, agent: p.vendors[0], branch: p.git?.branch || null, screen: own(p) ? null : p.text(Infinity).slice(-60_000),
    })));
    this.lookingForTickets = false;
    for (const p of panes) {
      if (found.tickets[p.id]) p.tickets = found.tickets[p.id];
      if (found.runs[p.id]) p.agentRuns = found.runs[p.id];
    }
    this.refreshSoon();
  }

  /** A workspace's tickets, once each. */
  ticketsOf(ws) {
    const all = new Map();
    for (const p of [ws.focused, ...ws.panes]) for (const t of p?.tickets || []) if (!all.has(t.key) && !ws.notTickets?.includes(t.key)) all.set(t.key, t);
    return [...all.values()].slice(0, 3);
  }

  async openTicket(ws, t, e) {
    if (t.url) return this.openLink(t.url, ws, e);
    for (let value = ""; ;) {
      value = await ask({ title: "Where is your Jira?", text: `Its address, to link to ${t.key}. It is kept in the settings.`, value, input: true, placeholder: "https://example.atlassian.net", ok: "Open" });
      const site = value == null ? null : readSite(value);
      if (value == null) return;
      if (!site) continue;
      await this.changeSettings({ "jira-url": site });
      this.ticketsAt = 0;
      this.lookForTickets();
      return this.openLink(`${site}/browse/${t.key}`, ws, e);
    }
  }

  async ticketMenu(ws, t) {
    const id = await api.popupMenu([{ id: "open", label: `Open ${t.key}` }, { id: "copy", label: "Copy Link", enabled: !!t.url }, null, { id: "not", label: "Not About This One" }]);
    if (id === "open") this.openTicket(ws, t);
    else if (id === "copy") navigator.clipboard.writeText(t.url);
    else if (id === "not") {
      ws.notTickets = [...(ws.notTickets || []), t.key].slice(-50);
      this.refresh(true);
      this.saveSoon();
    }
  }

  /** The key of the status that an agent's own hooks gave, if any. */
  hooked(p) {
    return Object.keys(p.status).find((k) => p.status[k].owner) || null;
  }

  /** What to call a pane's agent. */
  agentName(p) {
    const v = p.vendors[0];
    return (v === "other" && p.other) || VENDORS[v]?.label || v || "";
  }

  /** Codex began or ended a turn, says its log. */
  codexTurn(p, turn) {
    const before = p.turnAt;
    p.turnAt = turn.working ? 0 : turn.t;
    p.workedAt = p.workingSince = 0;
    // only one that ended while we looked, and that Codex's own notification didn't tell
    if (before === 0 && p.turnAt && !turn.stopped && !this.notes.some((n) => n.pane === p && n.t > Date.now() - 4000)) this.finished(p, turn.text || "Finished, ready for more");
  }

  finished(p, text) {
    this.notify(p, this.agentName(p), text, 0, true);
  }

  /** The status of an agent without hooks: from its log if it has one, else its screen. */
  seenStatus(p, turn) {
    for (const [k, st] of Object.entries(p.status)) if (st.seen && !p.vendors.includes(k)) delete p.status[k];
    const v = p.vendors[0];
    if (!v || v === "claude" || (p.status[v] && !p.status[v].seen)) return; // said by someone who knows
    const working = turn ? turn.working : !!p.activityWord;
    if (working || p.asking) p.hasWorked = v; // or an answered question would show for ever
    const [value, color, icon] = p.asking ? ["Needs input", "orange", "!"] : working ? ["Running", "green", "spinner"] : turn || p.hasWorked === v ? ["Ready", "blue"] : [];
    const was = p.status[v]?.value;
    if (value) p.status[v] = { value, color, icon, priority: 100, seen: true };
    if (value && value !== was) this.tell("status", p, { key: v, value });
  }

  /** What the agent asks, from its screen. Hooks tell late, or (Codex) not at all, and
   * nothing says that a question was answered: the screen is right about both. */
  checkQuestion(p) {
    const question = p.readQuestion();
    const key = this.hooked(p);
    const st = p.status[key];
    if (question) {
      if (!p.asking?.question || !sameQuestion(p.asking.question, question)) {
        p.asking = { question, t: p.asking?.t || Date.now(), told: p.asking?.told };
      }
      // give the agent's own hook a moment to say it first
      if (!p.asking.told && Date.now() - p.asking.t > 1500) {
        p.asking.told = true;
        if (!st) this.notify(p, this.agentName(p), question.text.split("\n").filter((l) => l.trim()).pop() || "Needs an answer");
      }
      return;
    }
    if (p.asking?.question) {
      p.asking = null;
      this.markRead(p);
    }
    if (st?.color === "orange" && p.activityWord) p.status[key] = { ...st, value: "Running", color: "green", icon: "spinner" };
    // it says it needs something that isn't a list of choices
    if (p.status[key]?.color === "orange") p.asking ||= { text: p.ws.note || "Needs your attention", t: Date.now(), told: true };
    else p.asking = null;
  }

  // ------------------------------------------------------------ commands (menu + shortcuts)
  command(cmd, arg) {
    const ws = this.cur;
    const p = ws?.focused;
    const scale = (s) => this.setFontScale(s);
    const actions = {
      "new-workspace": () => this.newWorkspace(),
      "new-ssh-workspace": () => this.newSshWorkspace(),
      "new-window": () => api.moveToWindow(null, null),
      "to-new-window": () => this.cur && this.moveToWindow(this.cur),
      "new-local-workspace": () => this.newLocalWorkspace(),
      "new-child-workspace": () => this.newWorkspace({ parent: ws }),
      "indent-workspace": () => ws && this.indent(ws),
      "outdent-workspace": () => ws && this.outdent(ws),
      "toggle-subtree": () => ws && this.toggleSubtree(ws.children.length ? ws : ws.parent),
      "new-group": () => this.newGroup({ withWs: ws }),
      "command-palette": () => this.palette.open(),
      "review-changes": () => this.reviewChanges(),
      phone: () => phoneDialog(this),
      welcome: () => welcome(this, ws && !ws.ssh ? ws.focused.cwd() : this.env.home),
      "ready-to-land": () => this.readyToLand(),
      "second-opinion": () => ws && this.secondOpinion(ws, { show: true }).catch(() => {}), // it says so itself
      notes: () => this.openNotes(),
      "new-worktree": () => this.newWorktree(),
      "worktree-setup": () => ws && this.askSetup(ws.focused.cwd(), ws.ssh),
      "new-tab": () => ws?.newTab(),
      "next-tab": () => ws?.stepTab(1),
      "prev-tab": () => ws?.stepTab(-1),
      "split-right": () => ws?.split("h"),
      "split-down": () => ws?.split("v"),
      // the last one takes its workspace with it
      "close-pane": () => (ws?.panes.length === 1 ? this.closeWs(ws) : p?.hangup()),
      "close-workspace": () => ws && this.closeWs(ws),
      "reopen-closed": () => this.reopen(),
      "zoom-pane": () => p && ws.zoom(p),
      "pane-to-tab": () => p && ws.movePane(p),
      "resize-left": () => p && ws.resize(p, -1, 0),
      "resize-right": () => p && ws.resize(p, 1, 0),
      "resize-up": () => p && ws.resize(p, 0, -1),
      "resize-down": () => p && ws.resize(p, 0, 1),
      "even-panes": () => ws?.arrange("tiled"),
      "pane-numbers": () => this.paneNumbers(),
      "copy-mode": () => p && copyMode(p, this),
      "sleep-agent": async () => p?.sleep && !await p.sleep() && this.notify(p, "", "Only an idle Claude Code on this computer can sleep"),
      "browser-bookmark": () => p?.kind === "browser" && p.bookmark(),
      "flash-pane": () => p?.flash?.(),
      "broadcast": () => {
        if (!ws) return;
        ws.broadcast = !ws.broadcast;
        ws.el.classList.toggle("broadcast", ws.broadcast);
        this.refresh();
      },
      "open-files": () => this.openFiles(),
      "find-in-files": () => this.openFiles({ find: true }),
      "toggle-unread": () => p && this.toggleUnread(p),
      "archive-workspace": () => this.cur && this.archive(this.cur),
      "mark-all-read": () => this.allWs().forEach((w) => w.panes.forEach((x) => this.markRead(x))),
      "browser-address": () => p?.kind === "browser" && p.$url.focus(),
      "browser-back": () => p?.kind === "browser" && p.view.goBack(),
      "browser-forward": () => p?.kind === "browser" && p.view.goForward(),
      "browser-reload": () => p?.kind === "browser" && p.view.reload(),
      "browser-devtools": () => p?.kind === "browser" && p.view.openDevTools(),
      "rename-workspace": () => ws && this.startRename({ ws }),
      "next-workspace": () => this.step(1),
      "prev-workspace": () => this.step(-1),
      "move-workspace-up": () => ws && this.moveWs(ws, -1),
      "move-workspace-down": () => ws && this.moveWs(ws, 1),
      "jump-unread": () => this.jumpToUnread(),
      "notifications": () => this.toggleNotes(),
      "toggle-sidebar": () => this.toggleSidebar(),
      "settings": () => (this.settingsPanel.isOpen ? this.settingsPanel.close() : this.settingsPanel.open()),
      "themes": () => (this.picker.isOpen ? this.picker.close(true) : this.picker.open()),
      "copy-one-line": () => {
        const s = p?.term?.getSelection();
        if (s) navigator.clipboard.writeText(oneLine(s, p.term.cols));
      },
      "last-workspace": () => this.allWs().includes(this.before) && this.select(this.before),
      "select-tab": () => { const t = arg === 9 ? ws?.tabs.at(-1) : ws?.tabs[arg - 1]; if (t) ws.showTab(t); },
      "focus-mode": () => {
        document.body.classList.toggle("focus-mode");
        for (const x of ws?.panes || []) x.refit();
      },
      "workspace-theme": () => ws && this.askTheme(ws),
      "workspace-icon": () => ws && this.askIcon(ws),
      "reveal-folder": () => ws && !ws.ssh && p && api.reveal(p.cwd()),
      "copy": () => {
        if (p?.kind === "browser" && document.activeElement === p.view) return p.view.copy();
        const s = p?.term?.getSelection();
        if (s) navigator.clipboard.writeText(s);
        else if (document.activeElement && document.activeElement !== p?.term?.textarea) document.execCommand("copy");
      },
      "paste": async () => {
        if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) && document.activeElement !== p?.term?.textarea) return document.execCommand("paste");
        if (p?.kind === "browser") return p.view.paste();
        const text = await navigator.clipboard.readText().catch(() => "");
        if (!text && p?.ws.ssh) return pasteImage(p, this);
        if (text) p?.term?.paste(text);
      },
      "select-all": () => (document.activeElement?.tagName === "INPUT" ? document.activeElement.select() : p?.kind === "browser" ? p.view.selectAll() : p?.term?.selectAll()),
      "clear": () => p?.term?.clear(),
      "open-browser": () => this.openBrowser(),
      "find": () => p && this.openFind(p),
      "prev-prompt": () => p?.marks?.jump(-1),
      "next-prompt": () => p?.marks?.jump(1),
      "copy-output": () => {
        const last = p?.marks?.last();
        if (!last) return p?.term && this.notify(p, "", "No command has run here since Maeve opened");
        navigator.clipboard.writeText(last.output);
        p.flash();
      },
      "select-output": () => {
        // the one at the top of the screen; at the foot of the scrollback, the last
        const buf = p?.term?.buffer.active;
        const c = buf && (buf.viewportY < buf.baseY ? p.marks.at(buf.viewportY) : p.marks.last());
        if (c?.output) p.term.selectLines(c.from, c.to);
      },
      "browser-hints": () => p?.kind === "browser" && p.hints(),
      "search-everywhere": () => this.everywhere.open(),
      "find-next": () => p?.search && (this.lastFind ? p.search.findNext(this.lastFind) : this.openFind(p)),
      "find-prev": () => p?.search && (this.lastFind ? p.search.findPrevious(this.lastFind) : this.openFind(p)),
      "font-bigger": () => scale(this.fontScale + 0.1),
      "font-smaller": () => scale(this.fontScale - 0.1),
      "font-reset": () => scale(1),
      "focus-left": () => ws?.focusDirection(-1, 0),
      "focus-right": () => ws?.focusDirection(1, 0),
      "focus-up": () => ws?.focusDirection(0, -1),
      "focus-down": () => ws?.focusDirection(0, 1),
      "next-pane": () => ws?.stepPane(1),
      "prev-pane": () => ws?.stepPane(-1),
      "rename-tab": () => ws?.renameTab(),
      "mute-workspace": () => ws && this.style(ws, { muted: !ws.muted }),
      "select-workspace": () => {
        const order = this.allWs();
        // like cmux: 9 is always the last workspace
        this.select(arg === 9 ? order[order.length - 1] : order[arg - 1]);
      },
    };
    actions[cmd]?.();
  }

  // ------------------------------------------------------------ settings
  fontFromSettings() {
    const mac = this.env.platform === "darwin";
    const own = this.env.font || this.settings["font-family"];
    const fallback = mac ? '"SF Mono", Menlo, Monaco, monospace'
      : '"JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono", "Liberation Mono", monospace';
    const quoted = own && !/[",]/.test(own) ? `"${own}"` : own;
    return { family: own ? `${quoted}, ${fallback}` : fallback, size: this.settings["font-size"] || (mac ? 13 : 14) };
  }

  /** The xterm.js options that settings control (the size also depends on the zoom). */
  termOptions() {
    const s = this.settings;
    return {
      fontFamily: this.font.family, lineHeight: s["line-height"], scrollback: s.scrollback,
      cursorStyle: s["cursor-style"], cursorBlink: s["cursor-blink"],
    };
  }

  async changeSettings(changes) {
    const st = await api.setSettings(changes);
    if (st.error) {
      // say so where it can be fixed (e.g. a read-only file)
      this.applySettings(st);
      this.settingsPanel.open();
      this.settingsPanel.error = st.error;
      this.settingsPanel.refresh();
    } else this.applySettings(st);
  }

  /** What settings do outside the terminals. */
  /** What the current workspace is marked with: the user's colour, else the theme's. */
  applyChosen() {
    const own = this.settings["selected-colour"];
    const colour = own && resolveColor(own);
    if (colour) document.documentElement.style.setProperty("--chosen", colour);
    else document.documentElement.style.removeProperty("--chosen");
  }

  applyChrome() {
    this.applyChosen();
    const s = this.settings;
    for (const side of ["right", "top", "bottom"]) document.body.classList.toggle(`at-${side}`, s["sidebar-position"] === side);
    document.body.classList.toggle("side-flat", this.flat);
    this.passKeys = fullScreenKeys(this.env.platform === "darwin", s["full-screen-keys"], s.shortcuts);
    this.folderRules = readFolderColours(s["folder-colours"]).rules || [];
    this.statusColours = readStatusColours(s["status-colours"]).map || {};
    document.body.classList.toggle("no-top", !s["show-top-bar"]);
    const css = document.documentElement.style;
    this.seeThrough = s["background-opacity"] < 100;
    document.body.classList.toggle("see-through", this.seeThrough);
    css.setProperty("--opacity", `${s["background-opacity"]}%`);
    document.documentElement.style.setProperty("--side-zoom", s["sidebar-text-size"] / 100);
    const keys = shortcuts(this.env.platform === "darwin", s.shortcuts);
    this.browserKeys = IN_BROWSER.map((c) => [c, keys[c]]);
    this.keys = Object.entries(keys).filter(([c, key]) => key && !IN_BROWSER.includes(c)).map(([, key]) => key);
    const mac = this.env.platform === "darwin";
    this.keys.push(...numberKeys(mac, s["workspace-keys"]), ...numberKeys(mac, s["tab-keys"]));
    this.keyOf = new Map(Object.entries(keys).filter(([c, key]) => key && !IN_BROWSER.includes(c)));
  }

  /** The sidebar is a row along the top or bottom. */
  get flat() {
    return ["top", "bottom"].includes(this.settings["sidebar-position"]);
  }

  /** Take on settings read from the file. */
  applySettings(st) {
    const old = this.settings;
    this.settingsState = st;
    this.settings = st.values;
    if (same(old, this.settings)) return;
    if (old.highlights !== this.settings.highlights) {
      this.highlights = readHighlights(this.settings.highlights).rules || [];
      for (const p of this.panesById.values()) p.paint?.();
    }
    this.applyChrome();
    this.font = this.fontFromSettings();
    const px = Math.round(this.font.size * this.fontScale * 10) / 10;
    for (const p of this.panesById.values()) p.applySettings(px);
    if (old["background-opacity"] !== this.settings["background-opacity"]) for (const p of this.panesById.values()) p.setTheme?.();
    if (["theme", "match-system", "dark-theme", "light-theme"].some((k) => old[k] !== this.settings[k])) {
      this.themeCfg = readThemes(this.settings).cfg;
      this.applyTheme();
    }
    this.$usage.hidden = !this.settings["show-usage"];
    this.$system.hidden = !this.settings["show-system"];
    this.usage.render();
    this.refresh();
  }

  // ------------------------------------------------------------ themes
  /** themeCfg is {match, theme, dark, light}: one theme, or a pair that follows the system. */
  themeProblems() {
    return readThemes(this.settings).problems.map((message) => ({ line: 0, message }));
  }

  initTheme() {
    this.preview = null;
    this.themeCfg = readThemes(this.settings).cfg;
    this.darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
    this.darkQuery.addEventListener("change", () => {
      if (!this.themeCfg.match) return;
      this.applyTheme();
      this.picker.systemChanged();
    });
    this.applyTheme();
  }

  /** From `maeve theme`: open the picker, or change the themes. */
  themeMessage(msg) {
    if (msg.action === "open") return this.picker.open();
    if (msg.action !== "set") return;
    let cfg = { ...this.themeCfg };
    if (findTheme(msg.name)) cfg = { ...cfg, theme: findTheme(msg.name), match: false };
    for (const kind of ["dark", "light"]) if (findTheme(msg[kind])) cfg = { ...cfg, [kind]: findTheme(msg[kind]), match: true };
    if (typeof msg.match === "boolean") cfg = withMatch(cfg, msg.match);
    this.setThemeCfg(cfg);
  }

  /** Which half of the pair the system calls for: only meaningful while matching it. */
  systemKind() {
    return this.darkQuery.matches ? "dark" : "light";
  }

  /** The theme name the settings call for right now. */
  activeThemeName() {
    const c = this.themeCfg;
    return c.match ? c[this.systemKind()] : c.theme;
  }

  setThemeCfg(cfg) {
    const changes = {};
    for (const [k, key] of [["match", "match-system"], ["theme", "theme"], ["dark", "dark-theme"], ["light", "light-theme"]]) {
      if (cfg[k] !== this.themeCfg[k]) changes[key] = cfg[k];
    }
    this.themeCfg = { ...cfg };
    this.applyTheme();
    if (Object.keys(changes).length) this.changeSettings(changes);
  }

  /** Show a theme without choosing it (the picker's preview); null goes back. */
  previewTheme(name) {
    this.preview = name;
    this.applyTheme();
  }

  applyTheme() {
    const name = this.preview || this.activeThemeName();
    // native menus and scrollbars follow the theme. Matching the system leaves them to
    // it, which also lets the prefers-color-scheme query report the system's setting
    api.setAppearance(this.themeCfg.match ? "system" : getTheme(name).dark ? "dark" : "light");
    const t = getTheme(name);
    if (this.theme === t) return;
    this.theme = t;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, String(v));
    root.style.colorScheme = t.dark ? "dark" : "light";
    document.body.classList.toggle("light", !t.dark);
    if (t.fx) document.body.dataset.fx = t.fx;
    else delete document.body.dataset.fx;
    for (const p of this.panesById.values()) if (p.term && !p.ws.theme) p.setTheme();
    this.system.draw(); // its colours are read from the theme
    if (!this.seeThrough) api.setWindowBg(t.vars["--bg"]);
  }

  setFontScale(s) {
    this.fontScale = Math.max(0.5, Math.min(3, Math.round(s * 10) / 10));
    const px = Math.round(this.font.size * this.fontScale * 10) / 10;
    for (const ws of this.allWs()) for (const p of ws.panes) p.setFontSize(px);
    this.saveSoon();
  }

  /** Close a workspace, asking first as the confirm-close setting says. */
  async closeWs(ws) {
    this.hidePreview();
    if (this.closing === ws) return;
    const how = this.settings["confirm-close"];
    const busy = ws.panes.find((p) => p.vendors.length && paneState(p) !== "idle");
    this.closing = ws;
    const go = how === "never" || (!busy && how !== "always")
      || await ask({ title: `Close ${ws.displayName()}?`, text: busy ? `${this.agentName(busy)} is in the middle of something there, and would be stopped.` : "Anything running in it will be stopped.", ok: "Close",
        check: { text: "Don't show this again", on: () => this.changeSettings({ "confirm-close": "never" }) } });
    this.closing = null;
    if (!go) return;
    if (this.allWs().includes(ws)) ws.close();
  }

  /** Close a group with every workspace in it. It asks whatever confirm-close says: that is
   * about one workspace, and this can be many. */
  async closeGroup(g) {
    this.hidePreview();
    if (this.closing === g || g.closing) return;
    let all = flatTree(g.workspaces);
    const unsaved = all.flatMap((ws) => ws.panes).find((p) => p.dirty);
    if (unsaved) return this.notify(unsaved, "", "Save the file open in it first");
    if (all.length) {
      const busy = all.flatMap((ws) => ws.panes).filter((p) => p.vendors.length && paneState(p) !== "idle").length;
      this.closing = g;
      const go = await ask({
        title: `Close ${g.name}?`,
        text: `This closes ${all.length === 1 ? "1 workspace" : `${all.length} workspaces`}. Anything running in ${all.length === 1 ? "it" : "them"} will be stopped${busy ? `, and ${busy === 1 ? "1 agent is" : `${busy} agents are`} in the middle of something` : ""}.`,
        ok: "Close Group",
      });
      this.closing = null;
      if (!go || !this.groups.includes(g)) return;
      const now = flatTree(g.workspaces);
      all = all.filter((ws) => now.includes(ws)); // some may have closed or moved meanwhile
    }
    if (!g.workspaces.length) return this.deleteGroup(g);
    g.closing = true; // it goes with its last workspace
    const order = this.allWs();
    const others = order.filter((ws) => !all.includes(ws));
    if (!others.length) this.newWorkspace({ root: true }); // or the window would close
    else if (all.includes(this.cur)) {
      const at = order.indexOf(this.cur);
      this.select(others.find((ws) => order.indexOf(ws) > at) || others.at(-1));
    }
    // the last one first: reopening them then gives the same order
    for (const ws of all.reverse()) ws.close();
  }

  /** What changed in the repository, beside its terminals. */
  reviewChanges(ws = this.cur) {
    if (!ws) return;
    const has = ws.panes.find((p) => p.kind === "review");
    if (has) return this.focusPane(has);
    ws.split("h", { review: ws.focused.cwd() });
  }

  /** The review pane, for a folder, showing the branch or what isn't committed. */
  openReview(ws, dir, since) {
    const has = ws.panes.find((p) => p.kind === "review" && (p.dir === dir || p.root === dir));
    if (has) has.look(since);
    this.focusPane(has || ws.split("h", { review: dir, since }));
  }

  /** The branches of all workspaces, and what can be merged. */
  readyToLand() {
    const has = [...this.panesById.values()].find((p) => p.kind === "land");
    if (has) return this.focusPane(has);
    this.cur?.split("h", { land: true });
  }

  /** Have another vendor's agent review a workspace's changes. Resolves to its answer. */
  async secondOpinion(ws, { dir, author, vendor, show = false } = {}) {
    author ||= ws.panes.find((p) => p.vendors.length);
    dir ||= (ws.panes.find((p) => p.kind === "review") || author || ws.focused).cwd();
    const tell = (text) => { this.notify(ws.focused, "", text); throw new Error(text); };
    if (ws.opinion?.state === "running") return tell("A review is running there already");
    const can = await api.reviewers();
    const set = this.settings["review-with"];
    const pick = vendor || set || can.find((v) => !author?.vendors.includes(v)) || can[0];
    if (!pick) return tell("Install Codex or Claude Code for a second opinion, or set review-command");
    if (pick === "own" && !this.settings["review-command"]) return tell("Set review-command to your reviewer first");
    if (pick !== "own" && !can.includes(pick)) return tell(`${VENDORS[pick]?.label || pick} is not installed here, or can't review`);
    const mine = ws.opinion = { state: "running", vendor: pick, name: pick === "own" ? "Your reviewer" : VENDORS[pick].label, t: Date.now(), dir, author };
    const changed = () => { for (const p of ws.panes) p.drawOpinion?.(); for (const p of this.panesById.values()) if (p.kind === "land") p.draw(); };
    changed();
    if (show) this.openReview(ws, dir, ws.panes.find((p) => p.kind === "review")?.since || "branch");
    const r = await api.opinion(ws.id, { vendor: pick, dir, host: ws.ssh || null, about: ws.about || (ws.name ?? "") });
    if (ws.opinion !== mine) throw new Error("stopped"); // dismissed meanwhile
    Object.assign(mine, r.error ? { state: "failed", text: r.error } : { state: "done", text: r.ok }, { t: Date.now() });
    changed();
    const about = author && this.panesById.has(author.id) ? author : ws.focused;
    if (about) this.notify(about, mine.name, r.error ? `Couldn't review the changes: ${r.error}` : "Has reviewed the changes", 0, true);
    if (r.error) throw new Error(r.error);
    return mine;
  }

  /** An agent in the workspace that can be given something to do. */
  readyAgent(ws) {
    return ws.panes.find((p) => p.vendors.length && paneState(p) === "idle") || null;
  }

  /** Send an agent what failed in CI. */
  async fixCI(ws, agent, { url, sha } = ws.ci) {
    if (ws.fixing) throw new Error("the log is being read already");
    ws.fixing = true;
    try {
      const r = await api.ciFailures(url, sha);
      if (r.error) throw new Error(r.error.split("\n").filter(Boolean).pop());
      if (!r.ok.length) throw new Error("nothing has failed there any more");
      // reading it took a while
      if (!this.panesById.has(agent.id) || !agent.vendors.length || paneState(agent) !== "idle") throw new Error("the agent is no longer ready for it");
      await reply(agent, ciMessage(sha, r.ok));
    } finally {
      ws.fixing = false;
    }
  }

  stopOpinion(ws) {
    if (ws.opinion?.state === "running") api.stopOpinion(ws.id);
    ws.opinion = null;
    for (const p of ws.panes) p.drawOpinion?.();
  }

  /** The workspace's notes, beside its terminals. */
  openNotes(ws = this.cur) {
    if (!ws) return;
    const has = ws.panes.find((p) => p.kind === "notes");
    if (has) return this.focusPane(has);
    ws.split("h", { notes: true });
  }

  /** The bar at the foot of the window. */
  drawFoot() {
    const on = this.settings["status-bar"];
    if (this.$foot.hidden === on) {
      this.$foot.hidden = !on;
      for (const p of this.cur?.panes || []) p.refit();
    }
    if (!on) return;
    const ws = this.cur;
    const p = ws?.focused;
    const cwd = p?.cwd() || "";
    if (this.settings["status-command"] && !ws?.ssh && Date.now() - (this.footAt || 0) > (cwd === this.footCwd ? 5000 : 500)) {
      this.footAt = Date.now();
      this.footCwd = cwd;
      api.statusCommand(cwd).then((text) => { this.footText = text; });
    }
    const last = p?.marks?.all.findLast((m) => m.output);
    const parts = [
      ws?.ssh ? `on ${ws.ssh}` : null, cwd.replace(this.env.home, "~"), ws?.branch ? `⎇ ${ws.branch}` : null, ws?.pr || null,
      last ? (last.end ? (last.code === null ? null : last.code ? `✗ exit ${last.code}` : "✓") : "running") : null,
    ].filter(Boolean);
    const seen = JSON.stringify([parts, this.settings["status-command"] ? this.footText : ""]);
    if (seen === this.footSeen) return;
    this.footSeen = seen;
    this.$foot.replaceChildren(...parts.map((text) => el("span", { text })), el("span.foot-own", { text: (this.settings["status-command"] && this.footText) || "" }));
  }

  async openWorktree(branch, cwd, opts) {
    const ssh = opts.parent?.ssh || null;
    const r = await api.worktree(cwd, branch, ssh);
    if (r.error) throw new Error(r.error);
    const ws = this.newWorkspace({ ...opts, cwd: r.ok.path, ssh, name: branch });
    const { path, made, problem } = r.ok;
    return { path, ws, problem, setup: made && this.settings["setup-worktrees"] ? await this.setUp(ws, path) : null };
  }

  /** Run a new worktree's setup in a tab of its own, which closes when that went well: the first
   * one is free for the agent. Resolves to the command, if the user hasn't said yes or no to it. */
  async setUp(ws, dir) {
    const { ok } = await api.worktreeSetup(dir, ws.ssh);
    if (!ok) return null; // no commit yet, say
    if (ok.allowed === null) return ok.run || null;
    if (!ok.allowed) return null;
    const p = ws.newTab({ cwd: dir, focus: false, run: `sh -c '${ok.allowed.replace(/'/g, "'\\''")}' && exit || maeve notify --title "Worktree setup" "It failed: see the Setup tab"` });
    ws.tabOf(p).name = "Setup";
    ws.drawTabs();
    return null;
  }

  /** Ask what sets up this project's worktrees, and keep the answer. */
  async askSetup(dir, ssh) {
    const r = await api.worktreeSetup(dir, ssh);
    if (r.error) return void await ask({ title: "Worktree setup", text: r.error });
    const { key, name, run, script, allowed } = r.ok;
    const text = `Runs in every new worktree of ${name}, in a tab of its own. Leave it empty for nothing. It asks again if the project's own way changes.${script === null ? "" : `\n\n.maeve/setup:\n${script.length > 1500 ? `${script.slice(0, 1500)}\n… (${script.length - 1500} more characters: read the file first)` : script}`}`;
    const answer = await ask({ title: "Worktree setup", text, input: true, empty: true, value: allowed ?? run, placeholder: "For example: npm ci", ok: "Allow" });
    if (answer != null) await api.allowSetup(key, { run, script }, answer.trim());
  }

  async newWorktree() {
    const ws = this.cur;
    if (!ws) return;
    let text = "A branch in a folder of its own, so that two agents don't edit the same files. A new branch starts from the current commit.";
    for (;;) {
      const branch = await ask({ title: "New git worktree", text, input: true, placeholder: "Branch", ok: "Open" });
      if (!branch) return;
      try {
        const made = await this.openWorktree(branch.trim(), ws.focused.cwd(), { parent: ws });
        if (made.problem) this.notify(made.ws.focused, "Worktree setup", made.problem);
        if (made.setup) {
          await this.askSetup(made.path, ws.ssh);
          await this.setUp(made.ws, made.path);
        }
        return made;
      } catch (e) {
        text = `That didn't work: ${e.message}`;
      }
    }
  }

  /** Servers it knows: those in use, and those in ~/.ssh/config. */
  async knownHosts() {
    return [...new Set([...this.allWs().map((ws) => ws.ssh).filter(Boolean), ...await api.sshHosts()])].slice(0, 20);
  }

  /** The same folder's twin elsewhere is a new workspace: say where. */
  newLocalWorkspace() {
    this.newWorkspace({ ssh: null, cwd: this.cur?.ssh ? this.env.home : undefined });
  }

  async newSshWorkspace() {
    const ssh = await ask({
      title: "New SSH workspace", text: "Its terminals keep running on the server, even while you aren't connected.",
      input: true, placeholder: "user@host, or a name from ~/.ssh/config", ok: "Connect", suggest: await this.knownHosts(),
    });
    if (ssh) this.newWorkspace({ ssh: ssh.trim() });
  }

  // ---- files
  /** The files pane, in the workspace's folder. */
  openFiles({ ws = this.cur, find = false } = {}) {
    if (!ws) return;
    const root = ws.focused.cwd();
    let p = ws.panes.find((x) => x.kind === "files");
    if (p) this.focusPane(p);
    else p = ws.split("h", { files: { dir: root } });
    if (find) requestAnimationFrame(() => p.$find.focus());
    return p;
  }

  /** A path clicked in a terminal: in the user's editor if there is one, else here. */
  async openPath(file, line, ws) {
    const own = this.settings["open-files-in"];
    if (!own) return this.openFile(file, line, ws);
    const { command, terminal } = editorCommand(own, file, line);
    if (terminal) return ws.newTab({ cwd: ws.focused.cwd(), run: command });
    if (ws.ssh) return this.openFile(file, line, ws); // out of reach for a program here
    const r = await api.openEditor(command);
    if (r.error) this.notify(ws.focused, "", `Couldn't open ${basename(file)}: ${r.error}`);
  }

  openFile(file, line = 0, ws = this.cur) {
    const p = ws.panes.find((x) => x.kind === "files");
    if (p) {
      this.focusPane(p);
      p.show(file, line);
      return p;
    }
    const cwd = ws.focused.cwd();
    return ws.split("h", { files: { dir: file.startsWith(`${cwd}/`) ? cwd : file.replace(/\/[^/]*$/, "") || "/", file, line } });
  }

  // ---- closed panes and workspaces, to have back
  /** A workspace that closes, as one: its tabs, splits and looks. */
  rememberWs(ws) {
    if (this.quitting) return;
    const { children, ...data } = savedWs(ws);
    eachLeaf(data.layout, (leaf) => { delete leaf.id; delete leaf.status; });
    this.keepClosed({ data, group: groupHead(ws.group) });
  }

  keepClosed(c) {
    (this.closed ||= []).push(c);
    if (this.closed.length > 30) this.closed.shift();
  }

  remember(ws, p) {
    if (this.quitting) return;
    const leaf = p.serialize ? p.serialize() : { cwd: p.cwd(), ...(p.name ? { name: p.name } : {}), ...(p.claude ? { claude: p.claude } : {}), ...(p.codex ? { codex: p.codex } : {}) };
    delete leaf.id;
    this.keepClosed({ leaf, ws, looks: { name: ws.name, ssh: ws.ssh, group: ws.group, color: ws.color, about: ws.about } });
  }

  /** Put a workspace away: its programs end, its layout and agents' conversations stay. */
  async archive(ws) {
    const busy = ws.panes.filter((p) => p.term && p.fg && !p.vendors.length).map((p) => p.fg);
    if (ws.panes.some((p) => p.dirty)) return this.notify(ws.focused, "", "Save the file open in it first");
    if (busy.length && !await ask({ title: `Archive ${ws.displayName()}?`, text: `This ends what runs in it: ${busy.join(", ")}`, ok: "Archive" })) return;
    const { children, ...data } = savedWs(ws);
    this.archived = [...(this.archived || []), { t: Date.now(), name: ws.displayName(), group: groupHead(ws.group), data }].slice(-100);
    if (this.allWs().length === 1) this.newWorkspace({ root: true }); // or the window would close
    await ws.close(true);
    this.save();
  }

  async unarchive(a) {
    this.archived = this.archived.filter((x) => x !== a);
    await this.putBack(a);
  }

  /** A workspace that was put away, with its agents' conversations. */
  async putBack({ data, group }) {
    const leaves = [];
    eachLeaf(data.layout, (n) => leaves.push(n));
    // on a server the server resumes them
    if (!data.ssh) for (const n of leaves) n.run = (n.claude || n.codex ? await api.resumeCommand(n) : n.resume) || undefined;
    this.adopt([{ ...group, collapsed: false, workspaces: [data] }]);
  }

  /** The pane or workspace closed last, back where it was if its workspace is still there. Its program
   * is gone, but an agent's conversation goes on. */
  async reopen() {
    const c = this.closed?.pop();
    if (!c) return;
    if (c.data) return this.putBack(c);
    const { leaf, looks } = c;
    // an agent's session: on a server the server resumes it
    if (!looks.ssh && (leaf.claude || leaf.codex)) leaf.run = await api.resumeCommand(leaf);
    if (this.allWs().includes(c.ws)) {
      const t = c.ws._addTab(leaf);
      this.registerPane(t.focused);
      c.ws.showTab(t);
      t.focused.attach();
      this.select(c.ws);
    } else {
      const ws = this.addWs(new Workspace(this, { layout: leaf, name: looks.name, ssh: looks.ssh }), this.groups.includes(looks.group) ? looks.group : this.groups[0], {});
      Object.assign(ws, { color: looks.color, about: looks.about });
      this.select(ws);
    }
    this.saveSoon();
  }

  /** A number on each pane for a moment: typing it goes there. */
  paneNumbers() {
    const panes = panesIn(this.cur.root).slice(0, 9);
    const signs = panes.map((p, i) => {
      const s = el("div.pane-no", { text: String(i + 1) });
      p.el.append(s);
      return s;
    });
    const done = () => {
      clearTimeout(timer);
      signs.forEach((s) => s.remove());
      window.removeEventListener("keydown", key, true);
    };
    const key = (e) => {
      if (/^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
      done();
      const p = panes[+e.key - 1];
      if (!p && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      p?.focus();
    };
    const timer = setTimeout(done, 3000);
    window.addEventListener("keydown", key, true);
  }

  /** A link that was clicked: where the settings say, or with Shift the other place. */
  openLink(url, ws, e) {
    if (/^https?:/i.test(url) && (this.settings["open-links-in"] === "maeve") !== !!e?.shiftKey) this.openBrowser(url, ws);
    else api.openExternal(url);
  }

  /** A page beside the terminals: in the workspace's browser pane, or a new one. */
  openBrowser(url = null, ws = this.cur) {
    if (!ws) return;
    const has = ws.panes.find((p) => p.kind === "browser");
    this.select(ws);
    if (!has) return ws.split("h", { url: url || "about:blank" });
    if (url) has.go(url);
    requestAnimationFrame(() => (url ? has.focus() : has.$url.focus()));
    return has;
  }

  openFind(p) {
    if (p.kind === "review") return;
    if (p.kind === "files" && !p.finder) return p.$find.focus();
    p.el.querySelector(".find")?.remove();
    const input = el("input.find-input", { placeholder: "Find", spellcheck: "false" });
    const close = () => {
      bar.remove();
      if (p.finder) p.finder.clear();
      else if (page) p.view.stopFindInPage("clearSelection");
      else p.search.clearDecorations();
      p.focus();
    };
    const page = p.kind === "browser";
    const go = (back) => (p.finder ? p.finder.go(input.value, back) : page ? input.value && p.view.findInPage(input.value, { forward: !back }) : back ? p.search.findPrevious(input.value) : p.search.findNext(input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      else if (e.key === "Enter") go(e.shiftKey);
    });
    input.addEventListener("input", () => { if (!page && !p.finder) this.lastFind = input.value; go(false); });
    const bar = el("div.find", input,
      el("button.tool", { title: "Previous", on: { click: () => go(true) } }, "↑"),
      el("button.tool", { title: "Next", on: { click: () => go(false) } }, "↓"),
      el("button.tool", { title: "Close", on: { click: close } }, "×"));
    p.el.append(bar);
    input.focus();
  }

  refocus() {
    requestAnimationFrame(() => {
      if (!this.editing && !this.settingsPanel.isOpen && !/^(INPUT|WEBVIEW)$/.test(document.activeElement?.tagName) && !document.activeElement?.closest(".rv-write")) this.cur?.focused?.focus();
    });
  }

  // ------------------------------------------------------------ sidebar rendering
  refreshSoon() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.refresh();
    });
  }

  refresh(force = false) {
    // an agent waiting for an answer counts once, seen or not, until it gets one
    const unread = new Set([...this.notes.filter((n) => !n.read && !n.pane.asking), ...this.alerts.asking()]).size;
    this.$bellCount.textContent = unread ? String(unread) : "";
    api.badge(unread);
    this.drawFoot();
    this.$title.textContent = this.cur ? this.cur.displayName() : "";
    document.title = this.cur ? `${this.cur.displayName()} — Maeve` : "Maeve";
    for (const ws of this.allWs()) this.refreshProgressClass(ws);
    // don't rebuild under an open rename box or a drag
    if (!force && (this.editing || this.dragWs)) return;
    const rows = [];
    // dragging a grouped workspace: a place to drop it out of its group
    if (this.dragWs && this.dragWs.group.name != null) rows.push(this.ungroupZone());
    for (const g of this.groups) {
      if (g.name != null) rows.push(this.groupRow(g));
      if (g.name == null || !g.collapsed) {
        const walk = (list, depth) => {
          list.forEach((ws, i) => {
            rows.push(this.wsRow(ws, depth, i === list.length - 1));
            if (!ws.collapsed) walk(ws.children, depth + 1);
          });
        };
        walk(g.workspaces, 0);
      }
    }
    // only touch the DOM when something changed: a rebuild under the pointer would
    // swallow double-clicks and restart animations
    const html = rows.map((r) => r.outerHTML).join("");
    if (force || html !== this._listHtml) {
      this._listHtml = html;
      this.$list.replaceChildren(...rows);
    }
    this.drawMinis();
    this.cur?.drawTabs();
    if (this.alerts.isOpen) this.alerts.fill();
    const input = this.$list.querySelector("input.rename");
    if (input) {
      input.focus();
      input.select();
    }
  }

  /** The live previews in the rows. They keep their canvas when the rows are rebuilt. */
  drawMinis() {
    if (document.hidden) return;
    const view = this.$list.getBoundingClientRect();
    const byId = new Map(this.allWs().map((ws) => [ws.id, ws]));
    for (const holder of this.$list.querySelectorAll(".ws-mini")) {
      const ws = byId.get(holder.dataset.ws);
      const r = holder.getBoundingClientRect();
      if (!ws || r.bottom < view.top - 100 || r.top > view.bottom + 100) continue;
      (ws.mini ||= new Mini(this, ws)).show(holder);
    }
  }

  ungroupZone() {
    const zone = el("div.ungroup-zone", {
      text: "No group",
      on: {
        dragover: (e) => { e.preventDefault(); zone.classList.add("over"); },
        dragleave: () => zone.classList.remove("over"),
        drop: (e) => { e.preventDefault(); if (this.dragWs) this.placeWs(this.dragWs, { group: this.groups[0] }); },
      },
    });
    return zone;
  }

  refreshProgressClass(ws) {
    for (const p of ws.panes) p.el.classList.toggle("unread", !!p.unreadAt);
  }

  renameInput(initial) {
    const input = el("input.rename", { value: initial || "", spellcheck: "false" });
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      if (save) this.finishRename(input.value.trim());
      else {
        this.editing = null;
        this.refresh(true);
        this.refocus();
      }
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    return input;
  }

  groupRow(g) {
    const all = flatTree(g.workspaces);
    const unread = all.filter((ws) => ws.unread).length;
    const editing = this.editing?.group === g;
    const row = el("div.grp-row", {
      on: {
        click: (e) => {
          if (e.target.tagName === "INPUT") return;
          g.collapsed = !g.collapsed;
          this.refresh();
          this.saveSoon();
        },
        dblclick: () => this.startRename({ group: g }),
        contextmenu: (e) => { e.preventDefault(); this.groupMenu(g); },
        mousedown: (e) => { if (e.button === 1) e.preventDefault(); }, // no autoscroll
        auxclick: (e) => { if (e.button === 1 && !editing) this.closeGroup(g); },
        dragover: (e) => { if (this.dragWs) { e.preventDefault(); row.classList.add("drop-into"); } },
        dragleave: () => row.classList.remove("drop-into"),
        drop: (e) => { e.preventDefault(); if (this.dragWs) this.placeWs(this.dragWs, { group: g }); },
      },
    },
    el("span.chev", { text: g.collapsed ? "▸" : "▾" }),
    el("span.grp-dot", { style: { color: GROUP_COLORS[g.color] }, text: "●" }),
    editing ? this.renameInput(g.name) : el("span.grp-name", { text: g.name.toUpperCase() }),
    unread ? el("span.grp-badge", { text: `● ${unread}` }) : null,
    el("span.grp-count", { text: String(all.length) }),
    editing ? null : el("button.grp-close", {
      text: "✕", title: "Close group and its workspaces (or middle-click it)", "aria-label": `Close group ${g.name}`, tabindex: "-1",
      on: { click: (e) => { e.stopPropagation(); this.closeGroup(g); }, dblclick: (e) => e.stopPropagation() },
    }));
    if (g.collapsed) {
      // agent statuses across the group, e.g. "2 Running" "1 Waiting"
      const counts = new Map();
      for (const ws of all) {
        for (const { st } of ws.statuses()) {
          const key = `${st.value}\0${st.color || ""}`;
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
      if (counts.size) {
        const agg = el("div.grp-agg");
        for (const [key, n] of [...counts].sort()) {
          const [value, color] = key.split("\0");
          agg.append(el("span", { style: { color: resolveColor(color) || "" }, text: `● ${n}\u00a0${value}` }));
        }
        return el("div.grp-wrap", row, agg);
      }
    }
    return row;
  }

  /** GitHub Actions for the workspace's branch; a click opens the run. */
  ciLine(ws) {
    const { state, workflow, detail, title } = ws.ci;
    const icon = { passed: "✓", failed: "✕", waiting: "!", queued: "○", cancelled: "⊘" }[state];
    return el(`div.ws-ci.ci-${state}`, { title },
      state === "running" ? el("span.spinner") : el("span.ci-icon", { text: icon }),
      el("span.ci-text", {
        text: `${workflow} ${state}${detail ? ` · ${detail}` : ""}`,
        on: {
          click: (e) => { e.stopPropagation(); if (ws.ci) api.openExternal(ws.ci.url); },
          dblclick: (e) => e.stopPropagation(),
        },
      }));
  }

  wsRow(ws, depth = 0, last = false) {
    const editing = this.editing?.ws === ws;
    const hidden = ws.collapsed ? flatTree(ws.children) : [];
    const statuses = ws.statuses();
    const tickets = this.ticketsOf(ws);
    const tests = this.failingTests(ws);
    const parts = [];
    const link = ws.ssh && this.links.get(ws.ssh)?.state;
    const cwd = (ws.focused || ws.panes[0])?.cwd();
    if (ws.branch && this.settings["show-git"]) {
      parts.push(`⎇ ${ws.branch}`);
      if (ws.pr) parts.push(ws.pr);
    } else if (cwd && cwd !== this.env.home && cwd !== "~") parts.push(ws.ssh ? cwd : cwd.replace(this.env.home, "~"));
    if (ws.panes.length > 1) parts.push(`${ws.panes.length} panes`);
    const ports = !this.settings["show-ports"] ? [] : ws.ports.slice(0, 4).map(({ port, name }) => el("button.ws-port", {
      text: `${name ? `${name} ` : ""}:${port}`,
      title: `${name || "A program"} is serving on port ${port}${ws.ssh ? ` of ${ws.ssh}` : ""}. Click to open it here${ws.ssh ? "" : " (Ctrl or Cmd: in your own browser)"}`,
      on: {
        click: (e) => {
          e.stopPropagation();
          if ((e.ctrlKey || e.metaKey) && !ws.ssh) api.openExternal(`http://localhost:${port}`);
          else this.openBrowser(`http://localhost:${port}`, ws);
        },
        dblclick: (e) => e.stopPropagation(),
      },
    }));
    if (!parts.length && !ports.length) {
      const t = (ws.focused || ws.panes[0])?.title;
      if (t) parts.push(t);
    }
    // vendor logos for agents running here, each next to its status pill if it has one
    const vendors = ws.vendors();
    const pillFor = new Set();
    const pills = statuses.map(({ pane, key, st }) => {
      const v = pane.vendors.includes(key) ? key : null;
      if (v) pillFor.add(v);
      const color = resolveColor(statusColour(this.statusColours, st.value) || st.color);
      // while it works, the agent's own word for it instead of "Running"
      const value = v && st.icon === "spinner" && pane.activityWord ? pane.activityWord : st.value;
      return el("span.pill", {
        title: `${key}: ${value}${ws.panes.length > 1 ? ` in ${pane.fg || basename(pane.cwd())}` : ""}`,
        style: color ? { color, background: `${color}29` } : {},
      },
      v ? vendorIcon(v, 11) : null,
      st.icon === "spinner" ? el("span.spinner") : st.icon && st.icon.length <= 2 ? el("span", { text: st.icon }) : null,
      el("span", { text: value }));
    });
    const working = resolveColor(this.statusColours.running) || "#98c379";
    for (const v of vendors) {
      if (pillFor.has(v)) continue;
      // agents without hooks (Codex, Gemini, ...): their spinner word shows they're working
      const word = ws.panes.find((p) => p.vendors.includes(v) && p.activityWord)?.activityWord;
      const label = (v === "other" && ws.panes.find((p) => p.other)?.other) || VENDORS[v]?.label || v;
      pills.unshift(word
        ? el("span.pill", { title: `${label}: ${word}`, style: { color: working, background: `${working}29` } },
          vendorIcon(v, 11), el("span.spinner"), el("span", { text: word }))
        : el("span.pill.plain", { title: `${label} running` }, vendorIcon(v, 11), el("span", { text: label })));
    }
    // what each pane runs, unless an agent pill already says it
    const cmds = ws.panes.filter((p) => p.fg && !p.vendors.length && !(p.fg.split(" ")[0] in p.status)).map((p) => p.fg);
    let prog = ws.progress;
    let hint = null;
    if (!prog) {
      const osc = ws.panes.find((p) => p.osc)?.osc;
      if (osc) {
        hint = osc.state;
        prog = { value: osc.pct / 100, label: "" };
      }
    }
    const row = el(`div.ws-row${ws === this.cur ? ".selected" : ""}${depth ? ".child" : ""}${last ? ".last" : ""}`, {
      draggable: !editing ? "true" : null,
      style: {
        ...(ws.colour() ? { [this.flat ? "borderTopColor" : "borderLeftColor"]: ws.colour() } : {}),
        "--depth": String(depth),
      },
      on: {
        click: () => { this.select(ws); },
        dblclick: () => this.startRename({ ws }),
        contextmenu: (e) => { e.preventDefault(); this.wsMenu(ws); },
        dragstart: (e) => {
          e.stopPropagation();
          this.dragWs = ws;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", "maeve-ws");
          this.hidePreview();
          // after the drag image is taken, add the "No group" drop zone
          if (ws.group.name != null) setTimeout(() => this.$list.prepend(this.ungroupZone()), 0);
        },
        dragend: () => { this.dragWs = null; this.refresh(true); },
        // like Tree Style Tab: the top quarter drops above, the bottom quarter below,
        // the middle makes it a child
        dragover: (e) => {
          if (!this.dragWs || this.isInside(ws, this.dragWs)) return;
          e.preventDefault();
          const zone = dropZone(row, e);
          row.classList.toggle("drop-above", zone === "above");
          row.classList.toggle("drop-below", zone === "below");
          row.classList.toggle("drop-into", zone === "into");
        },
        dragleave: () => row.classList.remove("drop-above", "drop-below", "drop-into"),
        drop: (e) => {
          e.preventDefault();
          if (!this.dragWs || this.isInside(ws, this.dragWs)) return;
          const zone = dropZone(row, e);
          if (zone === "into") this.placeWs(this.dragWs, { into: ws });
          else this.placeWs(this.dragWs, { target: ws, after: zone === "below" });
        },
        mouseenter: () => this.schedulePreview(ws, row),
        mouseleave: () => this.hidePreview(),
        mousedown: (e) => { if (e.button === 1) e.preventDefault(); }, // no autoscroll
        auxclick: (e) => { if (e.button === 1 && !editing) this.closeWs(ws); },
      },
    },
    el("div.ws-top",
      editing ? null : el("button.ws-close", {
        text: "✕", title: "Close workspace (or middle-click it)", "aria-label": `Close ${ws.displayName()}`, tabindex: "-1",
        on: { click: (e) => { e.stopPropagation(); this.closeWs(ws); }, dblclick: (e) => e.stopPropagation() },
      }),
      ws.children.length ? el("span.twisty", {
        title: ws.collapsed ? "Expand" : "Collapse",
        text: ws.collapsed ? "▸" : "▾",
        on: { click: (e) => { e.stopPropagation(); this.toggleSubtree(ws); }, dblclick: (e) => e.stopPropagation() },
      }) : null,
      ws.icon && !editing ? el("span.ws-icon", { text: ws.icon }) : null,
      editing ? this.renameInput(ws.name || ws.displayName()) : el("span.ws-title", { text: ws.displayName() }),
      hidden.length ? el("span.ws-folded", {
        title: hidden.map((c) => c.displayName()).join("\n"),
        text: `+${hidden.length}`,
      }) : null,
      ws.ssh ? el(`span.ws-place${link === "connected" ? "" : ".down"}`, {
        text: `⇅ ${ws.ssh.replace(/^.*@/, "")}${link === "connected" ? "" : link === "connecting" ? "…" : " off"}`,
        title: `Runs on ${ws.ssh}, and goes on there without this computer.${link === "connected" ? "" : link === "connecting" ? " Connecting." : " Not connected now."}`,
      }) : null,
      ws.muted ? el("span.ws-pin", { text: "muted", title: "No notifications from here" }) : null,
      ws.pinned ? el("span.ws-pin", { text: "⌃", title: "Pinned" }) : null,
      ws.unread || hidden.some((c) => c.unread) ? el("span.ws-dot", { text: "●" }) : null),
    ws.about ? el("div.ws-about", { text: ws.about, title: ws.about }) : null,
    pills.length ? el("div.pills", pills) : null,
    parts.length || ports.length ? el("div.ws-meta.with-ports", parts.length ? el("span", { text: parts.join("  ·  ") }) : null, ports) : null,
    this.settings["show-tickets"] && tickets.length ? el("div.ws-tickets", tickets.map((t) => el("button.ws-ticket", {
      title: `${t.title ? `${t.key}: ${t.title}\n` : ""}${t.url || "Click to say where your Jira is"}`,
      on: {
        click: (e) => { e.stopPropagation(); this.openTicket(ws, t, e); },
        dblclick: (e) => e.stopPropagation(),
        contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); this.ticketMenu(ws, t); },
      },
    }, el("b", { text: t.key }), t.title ? el("span", { text: t.title }) : null))) : null,
    tests ? this.testsLine(ws, tests) : null,
    ws.ci && this.settings["show-ci"] ? this.ciLine(ws) : null,
    cmds.length && this.settings["show-commands"] ? el("div.ws-proc", { text: cmds.map((c) => `▸ ${c}`).join("  ") }) : null,
    this.settings["show-preview"] ? el("div.ws-mini", { "data-ws": ws.id, style: { height: `${miniHeight}px` } }) : null,
    prog ? el("div.ws-progress",
      el(`div.bar${hint === 2 ? ".error" : hint === 4 ? ".paused" : hint === 3 ? ".busy" : ""}`,
        el("div.fill", { style: { width: `${Math.max(0, Math.min(1, prog.value)) * 100}%` } })),
      prog.label ? el("div.plabel", { text: prog.label }) : null) : null,
    ws.note && ws.unread ? el("div.ws-note", { text: ws.note }) : null);
    return row;
  }

  // ------------------------------------------------------------ hover preview
  schedulePreview(ws, row) {
    clearTimeout(this._prevT);
    if (!this.settings["hover-preview"]) return;
    const rect = row.getBoundingClientRect();
    this._prevT = setTimeout(() => this.showPreview(ws, rect), 450);
  }

  showPreview(ws, r) {
    if (this.dragWs || ws === this.cur) return;
    const shown = [...ws.panes].sort((a, b) => (a === ws.focused ? -1 : b === ws.focused ? 1 : 0)).slice(0, 4);
    const box = this.$preview;
    box.replaceChildren();
    for (const p of shown) {
      if (ws.panes.length > 1 || p.fg) {
        const cwd = p.cwd().replace(this.env.home, "~");
        box.append(el("div.preview-head", { text: p.fg ? `${p.fg}  ·  ${cwd}` : cwd }));
      }
      box.append(el("pre.preview-body", { text: p.snapshot() || "(empty)" }));
    }
    if (ws.panes.length > shown.length) box.append(el("div.preview-head", { text: `+${ws.panes.length - shown.length} more panes` }));
    const left = this.flat ? Math.min(r.left, innerWidth - 480) : document.body.classList.contains("at-right") ? r.left - 480 : r.right + 8;
    box.style.left = `${Math.max(8, left)}px`;
    box.style.top = this.flat && r.top < innerHeight / 2 ? `${r.bottom + 8}px` : this.flat ? "auto" : `${Math.max(8, Math.min(r.top, innerHeight - 380))}px`;
    box.style.bottom = this.flat && r.top >= innerHeight / 2 ? `${innerHeight - r.top + 8}px` : "auto";
    box.classList.add("show");
  }

  hidePreview() {
    clearTimeout(this._prevT);
    this.$preview.classList.remove("show");
  }
}

// ------------------------------------------------------------ tree helpers
/** Workspaces in sidebar order: each followed by its children, depth first. */
function flatTree(list) {
  return list.flatMap((ws) => [ws, ...flatTree(ws.children)]);
}

/** A subtree belongs to one group. */
function setGroup(ws, group) {
  ws.group = group;
  for (const c of ws.children) setGroup(c, group);
}

function dropZone(row, e) {
  const r = row.getBoundingClientRect();
  const y = document.body.classList.contains("side-flat") ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
  return y < 0.25 ? "above" : y > 0.75 ? "below" : "into";
}

// ------------------------------------------------------------ icons (symbolic, 16px)
const ICONS = {
  sidebar: "M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM6 3v10",
  plus: "M8 3v10M3 8h10",
  folder: "M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.5h5.9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-10.9a1 1 0 0 1-1-1zM8 7.5v4M6 9.5h4",
  "split-right": "M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8 3v10",
  "split-down": "M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM1.5 8h13",
  "folder-tree": "M2.5 2.5h4v3h-4zM9.5 6.5h4v3h-4zM9.5 11h4v3h-4zM4.5 5.5v7h5M4.5 8h5",
  diff: "M8 2.5v6M5 5.5h6M5 12.5h6",
  globe: "M8 2.2a5.8 5.8 0 1 0 0 11.6a5.8 5.8 0 1 0 0-11.6zM2.4 8h11.2M8 2.2c4 3.6 4 8 0 11.6c-4-3.6-4-8 0-11.6",
  palette: "M8 2.2a5.8 5.8 0 1 0 0 11.6c1 0 1.4-.7 1.1-1.4-.3-.9.3-1.8 1.3-1.8h1.5a1.9 1.9 0 0 0 1.9-1.9C13.8 4.9 11.3 2.2 8 2.2zM5 8h.01M6.3 5.2h.01M9.4 4.8h.01",
  gear: "M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6M10 2.7a1.8 1.8 0 1 0 0 3.6a1.8 1.8 0 1 0 0-3.6zM6 9.7a1.8 1.8 0 1 0 0 3.6a1.8 1.8 0 1 0 0-3.6z",
  bell: "M4 11V7a4 4 0 0 1 8 0v4l1.2 1.5H2.8zM6.5 13.8a1.6 1.6 0 0 0 3 0",
};
function svgIcon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("width", "16");
  s.setAttribute("height", "16");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", ICONS[name]);
  p.setAttribute("fill", "none");
  p.setAttribute("stroke", "currentColor");
  p.setAttribute("stroke-width", "1.3");
  p.setAttribute("stroke-linecap", "round");
  p.setAttribute("stroke-linejoin", "round");
  s.append(p);
  return s;
}

const app = new App();
window.__maeve = app; // for tests and the devtools console
app.start();
