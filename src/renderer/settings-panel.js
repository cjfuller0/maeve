// The settings window: every setting in src/shared/settings.js, with the settings file
// it edits shown at the top.
import { el } from "./util.js";
import { SETTINGS, format, same } from "../shared/settings.js";
import { VENDORS } from "./vendors.js";
import { withMatch } from "./themes.js";

const api = window.maeve;

export class SettingsPanel {
  constructor(app) {
    this.app = app;
    this.root = null;
  }

  get isOpen() {
    return !!this.root;
  }

  open() {
    if (this.root) return;
    this.error = this.errorKey = null;
    this.$body = el("div.set-body");
    this.dialog = el("div.set", { role: "dialog", "aria-label": "Settings", tabindex: "-1" },
      el("div.set-head", el("span", { text: "Settings" }), el("button.tool", { title: "Close (Esc)", on: { click: () => this.close() } }, "✕")),
      this.$body);
    this.root = el("div.set-backdrop", {
      on: {
        pointerdown: (e) => e.target === this.root && this.close(),
        keydown: (e) => {
          if (e.key === "Escape") this.close();
        },
      },
    }, this.dialog);
    document.body.append(this.root);
    this.render();
    this.dialog.focus();
  }

  close() {
    if (!this.root) return;
    document.activeElement?.blur?.(); // a text box being edited saves
    this.root.remove();
    this.root = null;
    this.app.refocus();
  }

  /** The settings changed, here or in the file. */
  refresh() {
    if (!this.root) return;
    const a = document.activeElement;
    // don't pull a text box out from under someone typing in it
    if (a?.matches?.(".set input[type=text], .set input[type=number]") && a.value !== a.dataset.saved) return;
    const key = a?.closest?.(".set-row")?.dataset.key;
    const top = this.$body.scrollTop;
    this.render();
    this.$body.scrollTop = top;
    const again = key && this.$body.querySelector(`[data-key="${key}"] .set-control :is(input, select, button)`);
    (again || this.dialog).focus({ preventScroll: true });
  }

  async set(key, value) {
    const { themeCfg } = this.app;
    // the theme in use carries over to the pair
    const pair = key === "match-system" && value ? withMatch(themeCfg, true) : themeCfg;
    const more = Object.fromEntries(["dark", "light"].filter((k) => pair[k] !== themeCfg[k]).map((k) => [`${k}-theme`, pair[k]]));
    const st = await api.setSettings({ [key]: value, ...more });
    this.error = st.error;
    this.errorKey = key;
    this.app.applySettings(st);
    this.refresh();
  }

  render() {
    const st = this.app.settingsState;
    const rows = [this.fileBox(st)];
    if (this.error && !this.errorKey) rows.push(el("div.set-problem", { role: "alert", text: `Not saved: ${this.error}` }));
    const problems = [...st.problems, ...this.app.themeProblems()];
    if (problems.length) {
      rows.push(el("div.set-problem", el("b", { text: "The settings file has mistakes; those lines are ignored:" }),
        problems.map((p) => el("div", { text: `${p.line ? `Line ${p.line}: ` : ""}${p.message}` }))));
    }
    const shown = (s) => Object.entries(s.when || {}).every(([k, v]) => [].concat(v).includes(st.values[k]));
    for (const s of SETTINGS.filter(shown)) rows.push(s.section ? el("h2.set-section", { text: s.section }) : this.row(s, st.values[s.key]));
    this.$body.replaceChildren(...rows);
  }

  fileBox(st) {
    const copy = el("button.set-btn", { text: "Copy path", on: { click: () => { navigator.clipboard.writeText(st.path); copy.textContent = "Copied"; } } });
    return el("div.set-file",
      el("div.set-file-label", { text: "Settings file" }),
      el("code.set-path", { text: st.displayPath, title: st.path }),
      el("div.set-actions",
        el("button.set-btn", {
          text: "Edit in a terminal", title: "Opens it in $EDITOR, in a new workspace",
          on: { click: () => { this.close(); this.app.newWorkspace({ name: "Maeve settings", run: "maeve config edit" }); } },
        }),
        el("button.set-btn", { text: "Show in folder", on: { click: () => api.revealSettings() } }),
        copy),
      el("div.set-help", { text: "This window edits that file, and saving the file updates Maeve straight away. From a terminal: maeve config" }),
      el("div.set-help", { text: `Saved workspaces are separate, in ${st.dataPath}` }));
  }

  row(s, value) {
    const changed = !same(value, s.default);
    return el("div.set-row", { "data-key": s.key },
      el("div.set-text",
        el("div.set-label", { text: s.label }),
        el("div.set-help", { text: s.help }),
        el("code.set-key", { text: s.key }),
        this.error && this.errorKey === s.key ? el("div.set-problem", { role: "alert", text: `Not saved: ${this.error}` }) : null),
      changed ? el("button.set-reset", { text: "Reset", title: `Back to ${format(s.default)}`, on: { click: () => this.set(s.key, s.default) } }) : null,
      el("div.set-control", this.control(s, value)));
  }

  control(s, value) {
    const label = { "aria-label": s.label };
    if (s.type === "bool") {
      return el("input.set-switch", { ...label, type: "checkbox", role: "switch", checked: value, on: { change: (e) => this.set(s.key, e.target.checked) } });
    }
    if (s.type === "choice") {
      return el("select.set-input", { ...label, on: { change: (e) => this.set(s.key, e.target.value) } },
        [...(s.default === null ? ["auto"] : []), ...s.options].map((o) => el("option", { value: o, text: o, selected: o === (value ?? "auto") })));
    }
    if (s.type === "theme") {
      return el("button.set-input", {
        ...label, text: `${value} …`,
        on: { click: () => { this.close(); this.app.picker.open(s.kind); } },
      });
    }
    if (s.type === "list") {
      const chip = (text, on, click) => el(`button.tp-chip${on ? ".on" : ""}`, { text, "aria-pressed": String(on), on: { click } });
      const now = value || [];
      return el("div.set-chips",
        chip("Auto", value === null, () => this.set(s.key, null)),
        s.options.map((o) => chip(VENDORS[o].label, now.includes(o), () => {
          const next = now.includes(o) ? now.filter((x) => x !== o) : [...now, o];
          this.set(s.key, next.length ? next : null);
        })));
    }
    const saved = value === null ? "" : String(value);
    const input = el("input.set-input", {
      ...label, type: s.type === "number" ? "number" : "text", value: saved, "data-saved": saved,
      placeholder: s.default === null ? "auto" : format(s.default), spellcheck: "false",
      min: String(s.min ?? ""), max: String(s.max ?? ""), step: String(s.step ?? ""),
      on: {
        change: () => {
          input.dataset.saved = input.value;
          this.set(s.key, input.value.trim() === "" ? s.default : input.value);
        },
      },
    });
    return input;
  }
}
