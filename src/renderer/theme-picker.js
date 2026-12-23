// The theme picker: search Maeve's own themes and Ghostty's whole collection, with live
// preview. Like cmux, the appearance can follow the system, with one theme for dark
// and one for light.
import { el } from "./util.js";
import { listThemes, swatches } from "./themes.js";

const FILTERS = [["all", "All"], ["maeve", "Maeve ✦"], ["dark", "Dark"], ["light", "Light"]];
const MODES = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];

export class ThemePicker {
  constructor(app) {
    this.app = app;
    this.root = null;
  }

  get isOpen() {
    return !!this.root;
  }

  /** slot: "dark" or "light" to choose that one, whatever is on screen now. */
  open(slot = null) {
    if (this.root) return this.input.focus();
    const app = this.app;
    app.settingsPanel.close();
    this.before = { ...app.themeCfg };
    // which slot a pick goes to: the one on screen now
    this.slot = slot || (app.themeCfg.appearance === "system" ? (app.systemDark() ? "dark" : "light") : app.themeCfg.appearance);
    this.filter = "all";
    this.input = el("input.tp-search", { placeholder: `Search ${listThemes().length} themes`, spellcheck: "false" });
    this.input.addEventListener("input", () => this.fill(true));
    this.input.addEventListener("keydown", (e) => this.onKey(e));
    this.$modes = el("div.tp-seg");
    this.$slots = el("div.tp-seg.tp-slots");
    this.$filters = el("div.tp-chips");
    this.$list = el("div.tp-list");
    this.$count = el("span.tp-count");
    this.root = el("div.tp-backdrop", { on: { pointerdown: (e) => e.target === this.root && this.close(true) } },
      el("div.tp", { role: "dialog", "aria-label": "Themes" },
        el("div.tp-head", this.input),
        el("div.tp-bar", el("span.tp-label", { text: "Appearance" }), this.$modes, this.$slots),
        this.$filters,
        this.$list,
        el("div.tp-foot", this.$count, el("span", { text: "↑↓ preview · Enter choose · Esc cancel" }))));
    document.body.append(this.root);
    if (slot) app.previewTheme(app.themeCfg[slot]);
    this.renderBar();
    this.fill(false);
    this.input.focus();
  }

  close(keep) {
    if (!this.root) return;
    if (!keep) this.app.setThemeCfg(this.before);
    else this.app.setThemeCfg(this.app.themeCfg); // drop any preview
    this.root.remove();
    this.root = null;
    this.app.refocus();
  }

  /** The appearance switch, and (following the system) which of its two themes to set. */
  renderBar() {
    const cfg = this.app.themeCfg;
    this.$modes.replaceChildren(...MODES.map(([id, label]) => el(`button${cfg.appearance === id ? ".on" : ""}`, {
      text: label,
      on: {
        click: () => {
          this.app.setThemeCfg({ ...this.app.themeCfg, appearance: id });
          if (id !== "system") this.slot = id;
          this.renderBar();
          this.fill(true);
          this.input.focus();
        },
      },
    })));
    this.$slots.style.display = cfg.appearance === "system" || this.slot !== cfg.appearance ? "" : "none";
    this.$slots.replaceChildren(...["dark", "light"].map((s) => el(`button${this.slot === s ? ".on" : ""}`, {
      title: `The theme used when the system is ${s}`,
      text: `${s === "dark" ? "Dark" : "Light"}: ${cfg[s]}`,
      on: {
        click: () => {
          this.slot = s;
          this.app.previewTheme(this.app.themeCfg[s]);
          this.renderBar();
          this.fill(true);
          this.input.focus();
        },
      },
    })));
    this.$filters.replaceChildren(...FILTERS.map(([id, label]) => el(`button.tp-chip${this.filter === id ? ".on" : ""}`, {
      text: label,
      on: { click: () => { this.filter = id; this.renderBar(); this.fill(false); this.input.focus(); } },
    })));
  }

  matches() {
    const q = this.input.value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    return listThemes().filter((t) => {
      if (this.filter === "maeve" && t.source !== "maeve") return false;
      if (this.filter === "dark" && !t.dark) return false;
      if (this.filter === "light" && t.dark) return false;
      const hay = `${t.name} ${t.description} ${t.source} ${t.dark ? "dark" : "light"}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  /** Rebuild the list. keepSel: keep the highlighted theme if it is still listed. */
  fill(keepSel) {
    const current = this.app.themeCfg[this.slot];
    const prev = keepSel ? this.shown?.[this.sel]?.name : null;
    this.shown = this.matches();
    let i = this.shown.findIndex((t) => t.name === (prev || current));
    if (i < 0 && keepSel) i = 0;
    this.sel = i;
    const rows = [];
    let section = null;
    this.shown.forEach((t, idx) => {
      if (t.source !== section) {
        section = t.source;
        rows.push(el("div.tp-section", { text: t.source === "maeve" ? "Maeve" : "Ghostty collection" }));
      }
      const sw = swatches(t.name);
      rows.push(el(`div.tp-row${idx === this.sel ? ".sel" : ""}${t.name === current ? ".cur" : ""}`, {
        on: {
          click: () => this.choose(idx, false),
          dblclick: () => this.choose(idx, true),
        },
      },
      el("div.tp-sw", { style: { background: sw.bg, color: sw.fg } },
        el("span.tp-aa", { text: "Aa" }),
        ...sw.colors.map((c) => el("i", { style: { background: c } }))),
      el("div.tp-text",
        el("div.tp-name", { text: t.name }),
        t.description ? el("div.tp-desc", { text: t.description }) : null),
      t.fx ? el("span.tp-fx", { title: "Styles the whole window", text: "✦" }) : null,
      el("span.tp-check", { text: t.name === current ? "✓" : "" })));
    });
    if (!rows.length) rows.push(el("div.tp-empty", { text: "No themes match" }));
    this.$list.replaceChildren(...rows);
    this.rowEls = [...this.$list.querySelectorAll(".tp-row")];
    this.$count.textContent = `${this.shown.length} theme${this.shown.length === 1 ? "" : "s"}`;
    this.rowEls[this.sel]?.scrollIntoView({ block: "center" });
  }

  move(d) {
    if (!this.shown.length) return;
    this.rowEls[this.sel]?.classList.remove("sel");
    this.sel = this.sel < 0 ? 0 : Math.max(0, Math.min(this.shown.length - 1, this.sel + d));
    const row = this.rowEls[this.sel];
    row.classList.add("sel");
    row.scrollIntoView({ block: "nearest" });
    this.app.previewTheme(this.shown[this.sel].name);
  }

  /** Make a theme the slot's choice; close: also close the picker. */
  choose(idx, close) {
    const t = this.shown[idx];
    if (!t) return;
    this.sel = idx;
    this.app.setThemeCfg({ ...this.app.themeCfg, [this.slot]: t.name });
    if (close) return this.close(true);
    this.renderBar();
    this.fill(true);
    this.input.focus();
  }

  onKey(e) {
    const page = Math.max(1, Math.floor(this.$list.clientHeight / 44) - 1);
    const keys = {
      ArrowDown: () => this.move(1),
      ArrowUp: () => this.move(-1),
      PageDown: () => this.move(page),
      PageUp: () => this.move(-page),
      Enter: () => (this.sel >= 0 ? this.choose(this.sel, true) : this.close(true)),
      Escape: () => this.close(false),
    };
    if (!keys[e.key]) return;
    e.preventDefault();
    keys[e.key]();
  }
}
