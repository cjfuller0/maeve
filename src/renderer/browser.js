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

const SIZES = { phone: [390, 844], tablet: [820, 1180], laptop: [1280, 800] };

/** "phone" or "390x844" -> [390, 844]; null for anything else. */
export function readSize(text) {
  if (Object.hasOwn(SIZES, text || "")) return SIZES[text];
  const m = String(text || "").match(/^(\d{2,4})x(\d{2,4})$/i);
  return m && +m[1] >= 100 && +m[2] >= 100 ? [+m[1], +m[2]] : null;
}

/** n names of one or two letters, none the start of another; easy ones first. */
export function hintNames(n) {
  const keys = [..."fjdkslaghrueiwotyvbncmxpqz"];
  if (n <= keys.length) return keys.slice(0, n);
  return keys.flatMap((a) => keys.map((b) => a + b)).slice(0, n);
}

export class BrowserPane {
  constructor(ws, { id, url, size }, app) {
    Object.assign(this, {
      kind: "browser", ws, app, id: /^[0-9a-f]{12}$/.test(id || "") ? id : newId(), url: url || "about:blank",
      status: {}, procs: [], vendors: [], unreadAt: 0, title: "", osc: null, fg: null, asking: null, claude: null, lastOutput: 0,
    });
    this.size = readSize(size); // [width, height] of a device, or null: as large as the pane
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
        btn("▯", "Size: as on a phone or tablet", () => this.sizeMenu()),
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
    at("dom-ready", () => { this.shown = true; this.refit(); });
    at("did-navigate-in-page", moved);
    at("page-title-updated", (e) => { this.title = e.title; visited(this.url, e.title); this.lastOutput = Date.now(); this.app.refreshSoon(); });
    at("did-start-loading", () => this.busy(true));
    at("did-stop-loading", () => this.busy(false));
    at("did-fail-load", (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return;
      this.url = e.validatedURL;
      this.$url.value = this.shownUrl();
      this.fail(`Could not open ${e.validatedURL}`, e.errorDescription, /ERR_CERT/.test(e.errorDescription) && this.certificate);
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

  fail(what, why, cert = null) {
    this.view.style.visibility = "hidden";
    this.$slot.replaceChildren(el("div.br-fail", el("b", { text: what }), why ? el("div", { text: why }) : null,
      cert ? el("div", { text: `Nobody vouches for this being ${cert.host}. That is usual for a server of your own; anywhere else, someone may be in between. It says it is ${cert.subject || "nobody"}, from ${cert.issuer || "nobody"}.` }) : null,
      cert ? el("button.set-btn", { text: "Open it anyway, until Maeve quits", on: { click: () => { api.trustCertificate(cert.host, cert.fingerprint); this.go(this.url); } } }) : null,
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
    const [w, h] = this.size || [b.width, b.height];
    const by = Math.min(1, b.width / w, b.height / h); // one that doesn't fit is shown smaller
    const box = { width: w * by, height: h * by };
    Object.assign(this.view.style, { left: `${b.left - a.left + (b.width - box.width) / 2}px`, top: `${b.top - a.top + (b.height - box.height) / 2}px`, width: `${box.width}px`, height: `${box.height}px` });
    if (this.shown && (by !== 1 || this.zoomed)) {
      this.view.setZoomFactor(by);
      this.zoomed = by !== 1;
    }
  }

  /** Show the page as on a device: phone, tablet, laptop, 390x844, or fit. */
  setSize(text) {
    if (text) {
      this.size = readSize(text);
      if (!this.size && text !== "fit") throw new Error(`"${text}" is not a size (${Object.keys(SIZES).join(", ")}, WIDTHxHEIGHT, or fit)`);
      this.refit();
      this.app.saveSoon();
    }
    return this.size ? this.size.join("x") : "fit";
  }

  async sizeMenu() {
    const now = this.setSize("");
    const id = await api.popupMenu([["fit", "As Large as the Pane"], ["phone", "Phone"], ["tablet", "Tablet"], ["laptop", "Laptop"]].map(([k, label]) => {
      const s = SIZES[k]?.join("x") || k;
      return { id: s, label: `${s === now ? "✓ " : ""}${label}${SIZES[k] ? ` (${SIZES[k].join(" × ")})` : ""}` };
    }));
    if (id) this.setSize(id);
  }

  pageId() {
    try {
      return this.view.getWebContentsId();
    } catch {
      return null; // not there yet
    }
  }

  /** Letters on everything that can be clicked: typing them clicks it. They are drawn over
   * the page, not in it. */
  async hints() {
    this.$hints?.end();
    const r = await this.drive("clickable", []);
    if (r.error) return;
    const spots = JSON.parse(r.ok);
    if (!spots.length) return;
    const zoom = this.view.getZoomFactor();
    const names = hintNames(spots.length);
    const signs = spots.map(([x, y], i) => el("span.hint", { text: names[i], style: { left: `${Math.max(0, x * zoom)}px`, top: `${Math.max(0, y * zoom)}px` } }));
    const box = el("div.hints", { tabindex: "-1", style: { left: this.view.style.left, top: this.view.style.top, width: this.view.style.width, height: this.view.style.height } }, signs);
    let typed = "";
    box.end = () => {
      if (this.$hints !== box) return; // taking it away also blurs it
      this.$hints = null;
      box.remove();
    };
    box.addEventListener("blur", box.end);
    box.addEventListener("keydown", async (e) => {
      if (/^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Backspace") typed = typed.slice(0, -1);
      else if (/^[a-z]$/i.test(e.key) && names.some((n) => n.startsWith(typed + e.key.toLowerCase()))) typed += e.key.toLowerCase();
      else {
        box.end();
        return this.view.focus();
      }
      const i = names.indexOf(typed);
      if (i < 0) return signs.forEach((s, k) => (s.hidden = !names[k].startsWith(typed)));
      box.end();
      this.view.focus();
      this.drive("clickAt", spots[i].slice(2));
    });
    this.$hints = box;
    this.body.append(box);
    box.focus();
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
    return { id: this.id, browser: this.url, ...(this.size ? { size: this.size.join("x") } : {}) };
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
