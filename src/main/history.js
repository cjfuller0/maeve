// Past conversations with Claude Code and Codex on this computer, from their own logs: what
// they were about, and which of them have some words in them. Read-only.
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PART = 96 * 1024; // of each end of a log: enough for its folder, its title and first prompt
const KEEP = 1500;

const lines = (text) => text.split("\n").flatMap((l) => {
  try {
    return l ? [JSON.parse(l)] : [];
  } catch {
    return []; // cut off
  }
});

/** What someone typed, or "" for what a program put there. */
function typed(content) {
  const text = typeof content === "string" ? content : (content || []).filter?.((c) => c.type === "text" || c.type === "input_text").map((c) => c.text).join(" ") || "";
  return /^\s*(<|Caveat:|\[Request interrupted|# AGENTS\.md)/.test(text) ? "" : text.replace(/\s+/g, " ").trim();
}

class History {
  constructor(home = os.homedir()) {
    this.roots = { claude: path.join(home, ".claude", "projects"), codex: path.join(home, ".codex", "sessions") };
    this.known = new Map(); // file -> {stamp, entry}
  }

  /** Every log, the latest first: [{file, vendor, t, size}]. */
  async files() {
    const out = [];
    const walk = async (dir, vendor, deep) => {
      for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (deep) await walk(f, vendor, deep - 1);
        } else if (e.name.endsWith(".jsonl")) {
          const st = await fs.promises.stat(f).catch(() => null);
          if (st?.size) out.push({ file: f, vendor, t: st.mtimeMs, size: st.size });
        }
      }
    };
    // Claude's are one folder down; deeper are its subagents'
    await Promise.all([walk(this.roots.claude, "claude", 1), walk(this.roots.codex, "codex", 3)]);
    return out.sort((a, b) => b.t - a.t).slice(0, KEEP);
  }

  /** {vendor, id, title, cwd, t}, or null for a log without a conversation. */
  async about(f) {
    const stamp = `${f.t}.${f.size}`;
    const had = this.known.get(f.file);
    if (had?.stamp === stamp) return had.entry;
    let entry = null;
    const fd = await fs.promises.open(f.file, "r").catch(() => null);
    if (!fd) return null;
    try {
      const part = async (at) => {
        const { bytesRead, buffer } = await fd.read(Buffer.alloc(PART), 0, PART, at);
        return lines(buffer.toString("utf8", 0, bytesRead));
      };
      const first = await part(0);
      const last = f.size > PART ? await part(Math.max(PART, f.size - PART)) : [];
      entry = f.vendor === "claude" ? this.claude(f, first, last) : this.codex(first);
    } finally {
      await fd.close();
    }
    entry &&= { vendor: f.vendor, t: f.t, ...entry };
    this.known.set(f.file, { stamp, entry });
    return entry;
  }

  claude(f, first, last) {
    const all = [...first, ...last];
    const id = path.basename(f.file, ".jsonl");
    const cwd = all.find((d) => typeof d.cwd === "string")?.cwd;
    const prompt = first.filter((d) => d.type === "user" && !d.isMeta && !d.isSidechain).map((d) => typed(d.message?.content)).find(Boolean);
    const named = all.findLast((d) => d.type === "custom-title")?.customTitle || all.findLast((d) => d.type === "ai-title")?.aiTitle;
    return cwd && (named || prompt) ? { id, cwd, title: String(named || prompt).slice(0, 200) } : null;
  }

  codex(first) {
    const meta = first.find((d) => d.type === "session_meta")?.payload;
    const prompt = first.filter((d) => d.type === "event_msg" && d.payload?.type === "user_message").map((d) => typed(d.payload.message)).find(Boolean);
    return meta?.id && meta.cwd && prompt ? { id: meta.id, cwd: meta.cwd, title: prompt.slice(0, 200) } : null;
  }

  async details(files, max) {
    const out = [];
    for (let i = 0; i < files.length && out.length < max; i += 16) out.push(...(await Promise.all(files.slice(i, i + 16).map((f) => this.about(f)))).filter(Boolean));
    return out.slice(0, max);
  }

  /** Conversations with these words in them (or in their title); without any, the latest. */
  async search(query, max = 40) {
    const files = await this.files();
    const q = query.trim();
    if (!q) return this.details(files, max);
    // as it stands in JSON
    const words = JSON.stringify(q).slice(1, -1);
    const dirs = Object.values(this.roots).filter((d) => fs.existsSync(d));
    if (!dirs.length) return [];
    const out = await new Promise((resolve) => {
      execFile("grep", ["-rliF", "--include=*.jsonl", "-e", words, ...dirs], { timeout: 15_000, maxBuffer: 4 << 20 }, (_e, o) => resolve(o || ""));
    });
    const hit = new Set(out.split("\n"));
    return this.details(files.filter((f) => hit.has(f.file)), max);
  }
}

module.exports = { History };
