// The files pane: a folder's tree, a search through it, and a text editor.
import { EditorView, basicSetup } from "codemirror";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, StreamLanguage } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { yaml } from "@codemirror/lang-yaml";
import { rust } from "@codemirror/lang-rust";
import { go } from "@codemirror/lang-go";
import { cpp } from "@codemirror/lang-cpp";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { el, newId, basename } from "./util.js";
import { ask } from "./dialog.js";

const api = window.maeve;

function language(file) {
  const name = basename(file).toLowerCase();
  const ext = name.split(".").pop();
  if (name === "dockerfile") return StreamLanguage.define(dockerFile);
  if (/^(js|mjs|cjs|jsx|ts|tsx|mts|cts)$/.test(ext)) return javascript({ jsx: /x$/.test(ext), typescript: /^[mc]?ts|tsx$/.test(ext) });
  const known = {
    py: python, md: markdown, markdown, json, jsonc: json, html, htm: html, vue: html, svelte: html, css, scss: css, yml: yaml, yaml, rs: rust, go,
    c: cpp, h: cpp, cc: cpp, cpp, hpp: cpp, java: cpp,
  };
  if (Object.hasOwn(known, ext)) return known[ext]();
  const old = { sh: shell, bash: shell, zsh: shell, fish: shell, toml, ini: toml, conf: toml, rb: ruby };
  return Object.hasOwn(old, ext) ? StreamLanguage.define(old[ext]) : [];
}

const join = (dir, name) => `${dir.replace(/\/$/, "")}/${name}`;

export class FilesPane {
  constructor(ws, { id, dir, file, line }, app) {
    Object.assign(this, {
      kind: "files", ws, app, id: /^[0-9a-f]{12}$/.test(id || "") ? id : newId(), dir, file: file || null, line: line || 0,
      status: {}, procs: [], vendors: [], unreadAt: 0, url: "", osc: null, fg: null, asking: null, claude: null, lastOutput: 0,
    });
    this.open = new Set([dir]); // folders unfolded in the tree
    this.names = new Map(); // folder -> its entries
    this.lang = new Compartment();
    this.$find = el("input.set-input.fl-find", {
      type: "text", spellcheck: "false", placeholder: "Find in files", "aria-label": "Find in files",
      on: { keydown: (e) => { e.stopPropagation(); if (e.key === "Enter") this.search(); else if (e.key === "Escape") { this.$find.value = ""; this.search(); } }, input: () => { clearTimeout(this.findT); this.findT = setTimeout(() => this.search(), 300); } },
    });
    this.$name = el("span.fl-name");
    this.$state = el("span.rv-sum");
    this.$save = el("button.set-btn.dlg-ok", { text: "Save", hidden: true, on: { click: () => this.save() } });
    this.$tree = el("div.fl-tree", { role: "tree", tabindex: "0", "aria-label": "Files", on: { focusin: () => app.onPaneFocus(this) } });
    this.$edit = el("div.fl-edit", { on: { focusin: () => app.onPaneFocus(this) } });
    this.el = el("div.pane.browser.files",
      el("div.br-bar", this.$find, this.$name, this.$state, this.$save, el("button.tool.br-btn", { text: "✕", title: "Close", "aria-label": "Close", on: { click: () => this.hangup() } })),
      el("div.fl-body", this.$tree, this.$edit));
    this.el.pane = this;
  }

  get title() {
    return this.file ? basename(this.file) : "Files";
  }

  get dirty() {
    return !!this.view && this.view.state.doc.toString() !== this.saved;
  }

  attach() {
    if (this.timer) return;
    this.timer = setInterval(() => this.el.offsetWidth && !document.hidden && this.look(), 2000);
    this.drawTree();
    if (this.file) this.show(this.file, this.line);
    else this.say("Pick a file");
  }

  say(text) {
    this.view?.destroy();
    this.view = null;
    this.$edit.replaceChildren(el("div.notes-empty", { text }));
    this.drawState();
  }

  // ---- the tree
  async drawTree() {
    const rows = [];
    const walk = async (dir, depth) => {
      const r = await api.files("list", dir, this.ws.ssh);
      if (r.error) return void rows.push(el("div.notes-empty", { text: r.error }));
      for (const e of r.ok) {
        const path = join(dir, e.name);
        rows.push(el(`div.fl-row${path === this.file ? ".on" : ""}`, {
          role: "treeitem", title: path, style: { paddingLeft: `${8 + depth * 13}px` },
          on: { click: () => (e.dir ? this.toggle(path) : this.show(path)) },
        }, el("span.chev", { text: e.dir ? (this.open.has(path) ? "▾" : "▸") : "" }), el("span", { text: e.name })));
        if (e.dir && this.open.has(path)) await walk(path, depth + 1);
      }
    };
    const turn = (this.turn = (this.turn || 0) + 1);
    rows.push(el("div.fl-row.fl-top", { title: `${this.dir}\nClick for the folder above`, on: { click: () => this.up() } }, el("span.chev", { text: "↑" }), el("b", { text: basename(this.dir) || "/" })));
    await walk(this.dir, 0);
    if (turn !== this.turn || this.$find.value) return;
    const seen = rows.map((r) => r.outerHTML).join("");
    if (seen === this.seenTree) return;
    this.seenTree = seen;
    const top = this.$tree.scrollTop;
    this.$tree.replaceChildren(...rows);
    this.$tree.scrollTop = top;
  }

  toggle(dir) {
    if (!this.open.delete(dir)) this.open.add(dir);
    this.drawTree();
  }

  up() {
    if (this.dir === "/" || this.dir === "~") return;
    this.dir = this.dir.replace(/\/[^/]*$/, "") || "/";
    this.drawTree();
    this.app.saveSoon();
  }

  async search() {
    const q = this.$find.value.trim();
    this.seenTree = null;
    if (!q) return this.drawTree();
    if (q.length < 2) return;
    const r = await api.files("find", this.dir, q, this.ws.ssh);
    if (this.$find.value.trim() !== q) return;
    const hits = r.ok || [];
    let last = null;
    this.$tree.replaceChildren(...(hits.length ? hits.flatMap((h) => {
      const go = { click: () => this.show(join(this.dir, h.file), h.line) };
      const head = h.file === last ? [] : [el("div.fl-row.fl-hit", { title: h.file, on: go }, el("span", { text: h.file }))];
      last = h.file;
      return h.line ? [...head, el("div.fl-row.fl-line", { title: h.text, on: go }, el("span.rv-no", { text: String(h.line) }), el("span", { text: h.text }))] : head;
    }) : [el("div.notes-empty", { text: r.error || "Nothing found" })]));
  }

  // ---- the editor
  /** Open a file, if what is open may go. */
  async show(file, line = 0) {
    if (file !== this.file && this.dirty && !await ask({ title: `Leave ${basename(this.file)}?`, text: "What you changed isn't saved.", ok: "Leave it unsaved" })) return;
    if (file === this.file && this.view) return this.goto(line);
    this.file = file;
    this.drawTree();
    const r = await api.files("read", file, this.ws.ssh);
    if (this.file !== file) return;
    if (r.error) return this.say(r.error);
    this.stamp = r.ok.stamp;
    this.saved = r.ok.text.replace(/\r\n?/g, "\n");
    this.crlf = /\r\n/.test(r.ok.text);
    this.view?.destroy();
    this.view = new EditorView({
      parent: this.$edit,
      state: EditorState.create({
        doc: this.saved,
        extensions: [
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (this.save(), true) }, indentWithTab]), basicSetup, syntaxHighlighting(classHighlighter),
          this.lang.of(language(file)), EditorView.updateListener.of((u) => u.docChanged && this.drawState()),
        ],
      }),
    });
    this.$edit.replaceChildren(this.view.dom);
    this.note = r.ok.fresh ? "new file" : "";
    this.drawState();
    this.goto(line);
    this.app.refreshSoon();
    this.app.saveSoon();
  }

  goto(line) {
    if (!this.view) return;
    if (line) {
      const at = this.view.state.doc.line(Math.min(line, this.view.state.doc.lines)).from;
      this.view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    }
    this.view.focus();
  }

  drawState() {
    const { dirty } = this;
    this.$name.textContent = this.file && this.view ? `${dirty ? "● " : ""}${this.file.startsWith(`${this.dir}/`) ? this.file.slice(this.dir.length + 1) : this.file}` : "";
    this.$name.title = this.file || "";
    this.$state.textContent = this.note || "";
    this.$save.hidden = !dirty;
  }

  async save(over = false) {
    if (!this.view || this.saving) return;
    const text = this.view.state.doc.toString();
    this.saving = true;
    const now = over ? (await api.files("stamp", this.file, this.ws.ssh)).ok : this.stamp;
    const r = await api.files("write", this.file, this.crlf ? text.replace(/\n/g, "\r\n") : text, now, this.ws.ssh);
    this.saving = false;
    if (r.error) {
      if (/changed by something else/.test(r.error) && await ask({ title: `Save over ${basename(this.file)}?`, text: "Something else changed the file since you opened it. Saving replaces that with yours.", ok: "Save mine" })) return this.save(true);
      this.note = r.error;
      return this.drawState();
    }
    this.saved = text;
    this.stamp = r.ok;
    this.note = "";
    this.drawState();
  }

  /** Keep up with what agents do to the tree and the open file. */
  async look() {
    if (!this.$find.value) this.drawTree();
    if (!this.view || this.saving) return;
    const { file } = this;
    const { ok } = await api.files("stamp", file, this.ws.ssh);
    if (this.file !== file || ok === undefined || ok === this.stamp || this.saving) return;
    if (this.dirty) {
      this.note = "changed on disk too";
      return this.drawState();
    }
    const r = await api.files("read", file, this.ws.ssh);
    if (r.error || this.file !== file || this.dirty) return;
    this.stamp = r.ok.stamp;
    this.saved = r.ok.text.replace(/\r\n?/g, "\n");
    const at = Math.min(this.view.state.selection.main.head, this.saved.length);
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: this.saved }, selection: { anchor: at } });
    this.note = "";
    this.drawState();
  }

  // ---- what panes have in common
  started() {}
  activity() { return null; }
  cwd() { return this.dir; }
  hasFocus() { return this.el.contains(document.activeElement); }
  focus() { (this.view || this.$tree).focus(); }
  refit() { this.view?.requestMeasure(); }
  text() { return this.view ? this.view.state.doc.toString() : ""; }
  snapshot() { return this.text().split("\n").slice(0, 24).join("\n"); }
  input() {}
  setFontSize() {}
  applySettings() {}
  serialize() { return { files: this.dir, ...(this.file ? { file: this.file } : {}), id: this.id }; }

  async hangup() {
    if (this.dirty && !await ask({ title: `Close ${basename(this.file)}?`, text: "What you changed isn't saved.", ok: "Close" })) return;
    this.ws.closePane(this);
  }

  dispose() {
    clearInterval(this.timer);
    this.view?.destroy();
    this.el.remove();
  }
}
