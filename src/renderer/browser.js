// A browser pane: a page beside the terminals. It stands in the split tree like a Pane.
// The page itself is not inside the pane's element but over it, in the workspace: moving a
// <webview> in the document would reload it, and splits move their panes about.
import { pressed } from "../shared/keys.js";
import { el, newId } from "./util.js";

const api = window.maeve;

/** What was typed in the address bar, as a URL: an address, a port, or a search. */
export function toUrl(text) {
  const t = text.trim();
  if (!t) return "about:blank";
  if (/^:?\d{2,5}(\/\S*)?$/.test(t)) return `http://localhost:${t.replace(/^:/, "")}`;
  if (/^(https?|file|data|view-source):|^about:blank$/i.test(t)) return t;
  if (/^\/\S/.test(t)) return `file://${encodeURI(t)}`;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/\S*)?$/i.test(t)) return `http://${t}`;
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

// ---- pages visited, and bookmarks, offered while typing an address
const PLACES = "browser-places";
function places() {
  try {
    return JSON.parse(localStorage.getItem(PLACES)) || {};
  } catch {
    return {};
  }
}

function keep(all) {
  const old = Object.entries(all).filter(([, p]) => !p.star).sort((a, b) => b[1].t - a[1].t).slice(400);
  for (const [u] of old) delete all[u];
  localStorage.setItem(PLACES, JSON.stringify(all));
}

function visited(url, title) {
  if (!/^https?:/.test(url)) return;
  const all = places();
  // without what follows ? and #: that is often a token
  const bare = all[url] ? url : url.replace(/[?#].*$/, "");
  all[bare] = { ...all[bare], title: title || all[bare]?.title || "", t: Date.now() };
  keep(all);
}

function offer() {
  let list = document.getElementById("br-places");
  if (!list) document.body.append(list = el("datalist", { id: "br-places" }));
  const all = Object.entries(places()).sort((a, b) => !!b[1].star - !!a[1].star || b[1].t - a[1].t).slice(0, 200);
  list.replaceChildren(...all.map(([u, p]) => el("option", { value: u, label: `${p.star ? "★ " : ""}${p.title}` })));
}

export class BrowserPane {
  constructor(ws, { id, url }, app) {
    Object.assign(this, {
      kind: "browser", ws, app, id: /^[0-9a-f]{12}$/.test(id || "") ? id : newId(), url: url || "about:blank",
      status: {}, procs: [], vendors: [], unreadAt: 0, title: "", osc: null, fg: null, asking: null, claude: null, lastOutput: 0,
    });
    const btn = (text, title, fn) => el("button.tool.br-btn", { text, title, "aria-label": title, on: { click: fn } });
    this.$back = btn("‹", "Back", () => this.view.goBack());
    this.$fwd = btn("›", "Forward", () => this.view.goForward());
    this.$reload = btn("⟳", "Reload", () => (this.loading ? this.view.stop() : this.view.reload()));
    this.$url = el("input.br-url", {
      type: "text", list: "br-places", spellcheck: "false", placeholder: "Address, port or search", "aria-label": "Address",
      on: {
        focus: () => { this.app.onPaneFocus(this); this.$url.select(); offer(); },
        blur: () => (this.$url.value = this.shownUrl()),
        keydown: (e) => {
          if (e.key === "Enter") this.go(this.$url.value);
          else if (e.key === "Escape") this.view.focus();
        },
      },
    });
    this.$slot = el("div.br-slot");
    this.el = el("div.pane.browser",
      el("div.br-bar", this.$back, this.$fwd, this.$reload, this.$url,
        (this.$star = btn("☆", "Bookmark", () => this.bookmark())),
        btn("↗", "Open in your own browser", () => api.openExternal(this.url)),
        btn("⚙", "Developer tools", () => this.view.openDevTools()),
        btn("✕", "Close", () => this.hangup())),
      this.$slot);
    this.el.pane = this;
    this.el.addEventListener("keydown", (e) => {
      const cmd = app.browserKeys.find(([, k]) => pressed(e, k))?.[0];
      if (!cmd) return;
      e.preventDefault();
      e.stopPropagation();
      app.command(cmd);
    }, true);
    this.view = document.createElement("webview");
    this.view.className = "br-view";
    this.view.setAttribute("allowpopups", "");
    this.ready = new Promise((r) => this.view.addEventListener("dom-ready", r, { once: true }));
    this.wire();
  }

  wire() {
    const v = this.view;
    const at = (name, fn) => v.addEventListener(name, fn);
    const moved = (e) => {
      if (e.isMainFrame === false) return;
      this.url = e.url;
      visited(e.url, this.title);
      this.drawStar();
      this.lastOutput = Date.now();
      if (document.activeElement !== this.$url) this.$url.value = this.shownUrl();
      this.$back.disabled = !v.canGoBack();
      this.$fwd.disabled = !v.canGoForward();
      this.app.refreshSoon();
      this.app.saveSoon();
    };
    at("did-navigate", moved);
    at("did-navigate-in-page", moved);
    at("page-title-updated", (e) => { this.title = e.title; visited(this.url, e.title); this.lastOutput = Date.now(); this.app.refreshSoon(); });
    at("did-start-loading", () => this.busy(true));
    at("did-stop-loading", () => this.busy(false));
    at("did-fail-load", (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return;
      this.url = e.validatedURL;
      this.$url.value = this.shownUrl();
      this.fail(`Could not open ${e.validatedURL}`, e.errorDescription);
    });
    at("render-process-gone", () => this.fail("This page crashed", ""));
    at("focus", () => this.app.onPaneFocus(this));
  }

  shownUrl() {
    return this.url === "about:blank" ? "" : this.url;
  }

  busy(on) {
    this.loading = on;
    this.$reload.textContent = on ? "✕" : "⟳";
    this.$reload.title = on ? "Stop" : "Reload";
    if (on) {
      this.$slot.replaceChildren();
      this.view.style.visibility = "";
    }
  }

  fail(what, why) {
    this.view.style.visibility = "hidden";
    this.$slot.replaceChildren(el("div.br-fail", el("b", { text: what }), why ? el("div", { text: why }) : null,
      el("button.set-btn", { text: "Try again", on: { click: () => this.go(this.url) } })));
  }

  async go(text) {
    const url = toUrl(text);
    this.url = url;
    await this.ready;
    this.view.focus();
    this.view.loadURL(url).catch(() => {}); // did-fail-load says so
  }

  attach() {
    if (this.opened) return;
    this.opened = true;
    this.body = this.el.closest(".tab-body");
    this.body.classList.add("has-browser");
    this.ws.el.classList.add("has-browser");
    this.load();
    this.$url.value = this.shownUrl();
    this.ro = new ResizeObserver(() => this.refit());
    this.ro.observe(this.$slot);
    this.ro.observe(this.body);
    this.refit();
  }

  async load() {
    // in an ssh workspace, pages are fetched by the server
    const partition = this.ws.ssh ? await api.browseThrough(this.ws.ssh) : "persist:browser";
    this.view.setAttribute("partition", partition);
    this.view.setAttribute("src", this.url);
    this.body.append(this.view);
  }

  bookmark() {
    const all = places();
    const p = all[this.url] || { title: this.title, t: Date.now() };
    all[this.url] = { ...p, star: !p.star };
    keep(all);
    this.drawStar();
  }

  drawStar() {
    const on = !!places()[this.url]?.star;
    this.$star.textContent = on ? "★" : "☆";
    this.$star.title = on ? "Remove the bookmark" : "Bookmark";
  }

  /** The pane went to another tab or workspace; a page can't, without loading again. */
  moved() {
    this.ro.disconnect();
    this.view.setAttribute("src", this.url);
    this.view.remove();
    this.body = this.el.closest(".tab-body");
    this.body.classList.add("has-browser");
    this.ws.el.classList.add("has-browser");
    this.body.append(this.view);
    this.ro.observe(this.$slot);
    this.ro.observe(this.body);
  }

  /** Lay the page over its place in the pane. */
  refit() {
    if (!this.opened) return;
    const a = this.body.getBoundingClientRect();
    const b = this.$slot.getBoundingClientRect();
    if (!b.width) return;
    Object.assign(this.view.style, { left: `${b.left - a.left}px`, top: `${b.top - a.top}px`, width: `${b.width}px`, height: `${b.height}px` });
  }

  focus() {
    if (this.url === "about:blank") this.$url.focus();
    else this.view.focus();
  }

  hasFocus() {
    return document.activeElement === this.view || document.activeElement === this.$url;
  }

  cwd() {
    return this.ws.panes.find((p) => !p.kind)?.cwd() || this.app.env.home;
  }

  snapshot() {
    return `${this.title}\n${this.url}`;
  }

  text() {
    return this.snapshot();
  }

  /** Do something in the page, for `maeve browser`. */
  async drive(op, args, timeout) {
    await this.ready;
    return api.driveBrowser(this.view.getWebContentsId(), op, args, timeout);
  }

  serialize() {
    return { id: this.id, browser: this.url };
  }

  hangup() {
    this.ws.closePane(this);
  }

  dispose() {
    this.ro?.disconnect();
    this.view.remove();
  }

  // a terminal has these; a page has no use for them
  applySettings() {}
  setFontSize() {}
  started() {}
  activity() { return null; }
}
