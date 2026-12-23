// The user's own reactions to what happens: ~/.config/maeve/automations, lines of
//   EVENT [words that must be in it] = command
// The command runs with sh, with what happened in MAEVE_* variables: never in the command's
// text, since an agent, or a server, writes some of it.
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");

const EVENTS = ["notification", "status", "read", "pane-opened", "pane-closed"];
const RUNNING = 8; // at once

function parse(text) {
  const rules = [];
  const problems = [];
  text.split(/\r?\n/).forEach((l, i) => {
    if (!l.trim() || /^\s*#/.test(l)) return;
    const m = l.match(/^\s*([a-z-]+)\s*(?:"([^"]*)"|([^="]*?))\s*=\s*(\S.*?)\s*$/);
    if (!m || !EVENTS.includes(m[1])) return problems.push(`line ${i + 1}: expected "EVENT [text] = command", with one of ${EVENTS.join(", ")}`);
    rules.push({ event: m[1], has: (m[2] ?? m[3] ?? "").toLowerCase(), run: m[4] });
  });
  return { rules, problems };
}

const matches = (rule, ev) => rule.event === ev.event && (!rule.has || Object.entries(ev).some(([k, v]) => k !== "event" && String(v ?? "").toLowerCase().includes(rule.has)));

class Automations {
  constructor(file, env = {}) {
    Object.assign(this, { file, env, seen: null, rules: [], running: 0 });
  }

  read() {
    let st = null;
    try {
      st = fs.statSync(this.file);
      if (this.seen === st.mtimeMs) return;
      const { rules, problems } = parse(fs.readFileSync(this.file, "utf8"));
      this.rules = rules;
      for (const p of problems) console.error(`maeve: ${this.file}: ${p}`);
    } catch {
      this.rules = [];
    }
    this.seen = st?.mtimeMs ?? null;
  }

  happened(ev) {
    this.read();
    for (const r of this.rules) {
      if (this.running >= RUNNING || !matches(r, ev)) continue;
      const env = { ...process.env, ...this.env };
      for (const k of Object.keys(env)) if (k.startsWith("ELECTRON_")) delete env[k];
      for (const [k, v] of Object.entries(ev)) env[`MAEVE_${k.toUpperCase().replace(/-/g, "_")}`] = String(v ?? "").replace(/\0/g, "").slice(0, 4000);
      this.running++;
      execFile("/bin/sh", ["-c", r.run], { env, timeout: 60_000 }, (e, _o, err) => {
        this.running--;
        if (e) console.error(`maeve: automation "${r.run}": ${err.trim() || e.message}`);
      });
    }
  }
}

module.exports = { Automations, parse, matches };
