// Token usage and plan limits per coding-agent vendor, from the agents' own local logs.
//
//  Claude Code: ~/.claude/projects/**/<session>.jsonl, one line per assistant message
//               with message.usage. Plan limits arrive separately, from the statusline
//               feed (see setLimits), when Claude Code provides them.
//  Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, token_count events with
//               cumulative totals and rate_limits.
//  Others:      no local usage data.
//
// Tokens counted are the ones that cost: input + cache writes + output. Cache reads
// are left out: they dwarf everything else and are billed at a fraction.
// Files are read incrementally: only bytes appended since the last scan are parsed.
const fs = require("fs");
const path = require("path");
const os = require("os");

const KEEP_MS = 24 * 3600_000;

class Usage {
  constructor({ home = os.homedir(), now = () => Date.now() } = {}) {
    this.home = home;
    this.now = now;
    this.files = new Map(); // path -> {offset, rest, codexTotal}
    this.events = { claude: [], codex: [] }; // [{t, tokens}]
    this.seen = new Set(); // claude message ids
    this.limits = {}; // vendor -> {t, windows: [{label, pct, resetsAt}]}
  }

  // ---- scanning
  scan() {
    const since = this.now() - KEEP_MS;
    for (const f of this._claudeFiles(since)) this._read(f, (line) => this._claudeLine(line));
    for (const f of this._codexFiles(since)) this._read(f, (line, st) => this._codexLine(line, st));
    for (const v of Object.keys(this.events)) this.events[v] = this.events[v].filter((e) => e.t >= since);
  }

  _recent(dir, since, depth) {
    const out = [];
    const walk = (d, n) => {
      let ents;
      try {
        ents = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && n > 0) walk(p, n - 1);
        else if (e.isFile() && e.name.endsWith(".jsonl")) {
          try {
            if (fs.statSync(p).mtimeMs >= since) out.push(p);
          } catch {
            /* gone */
          }
        }
      }
    };
    walk(dir, depth);
    return out;
  }

  _claudeFiles(since) {
    // projects/<project>/<sid>.jsonl and projects/<project>/<sid>/subagents/*.jsonl
    return this._recent(path.join(this.home, ".claude", "projects"), since, 3);
  }

  _codexFiles(since) {
    const root = path.join(this.home, ".codex", "sessions");
    const out = [];
    for (const back of [0, 1]) {
      const d = new Date(this.now() - back * 86400_000);
      const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"),
        String(d.getDate()).padStart(2, "0"));
      out.push(...this._recent(dir, since, 0));
    }
    return [...new Set(out)];
  }

  _read(file, onLine) {
    let st = this.files.get(file);
    if (!st) this.files.set(file, (st = { offset: 0, rest: "", codexTotal: null }));
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    if (size < st.offset) Object.assign(st, { offset: 0, rest: "", codexTotal: null }); // rewritten
    if (size === st.offset) return;
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(size - st.offset);
      fs.readSync(fd, buf, 0, buf.length, st.offset);
      st.offset = size;
      const lines = (st.rest + buf.toString("utf8")).split("\n");
      st.rest = lines.pop(); // partial last line: finish it next scan
      for (const line of lines) {
        if (!line) continue;
        try {
          onLine(JSON.parse(line), st);
        } catch {
          /* not JSON */
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  _claudeLine(d) {
    const u = d?.message?.usage;
    if (d?.type !== "assistant" || !u || !d.timestamp) return;
    const id = d.message.id || d.requestId;
    if (id) {
      if (this.seen.has(id)) return; // one message is logged once per content block
      this.seen.add(id);
    }
    const tokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
    const t = Date.parse(d.timestamp);
    if (tokens > 0 && t) this.events.claude.push({ t, tokens });
  }

  _codexLine(d, st) {
    const p = d?.payload;
    if (d?.type !== "event_msg" || p?.type !== "token_count") return;
    const t = Date.parse(d.timestamp);
    const tot = p.info?.total_token_usage;
    if (tot && t) {
      // the same totals are often reported twice: count increases only
      const fresh = (x) => (x.input_tokens || 0) - (x.cached_input_tokens || 0) + (x.output_tokens || 0);
      const prev = st.codexTotal;
      const delta = prev ? fresh(tot) - fresh(prev) : fresh(tot);
      if ((!prev || tot.total_tokens > prev.total_tokens) && delta > 0) this.events.codex.push({ t, tokens: delta });
      if (!prev || tot.total_tokens >= prev.total_tokens) st.codexTotal = tot;
    }
    const rl = p.rate_limits;
    if (rl && t && (!this.limits.codex || t >= this.limits.codex.t)) {
      const windows = [];
      for (const w of [rl.primary, rl.secondary]) {
        if (w && typeof w.used_percent === "number") {
          windows.push({ label: windowLabel(w.window_minutes), pct: w.used_percent, resetsAt: (w.resets_at || 0) * 1000 });
        }
      }
      if (windows.length) this.limits.codex = { t, windows };
    }
  }

  /** Claude Code statusline JSON (rate_limits), forwarded by `maeve claude-statusline`. */
  setLimits(vendor, rateLimits, t = this.now()) {
    const windows = parseRateLimits(rateLimits);
    if (windows.length) this.limits[vendor] = { t, windows };
  }

  // ---- summary for the chart
  /** Binned tokens per vendor over the last spanMs, plus totals and limits. */
  summary({ spanMs = 5 * 3600_000, binMs = 10 * 60_000 } = {}) {
    const end = Math.ceil(this.now() / binMs) * binMs;
    const start = end - spanMs;
    const n = Math.round(spanMs / binMs);
    const vendors = {};
    for (const [v, evs] of Object.entries(this.events)) {
      const bins = new Array(n).fill(0);
      let total = 0;
      for (const e of evs) {
        if (e.t < start || e.t >= end) continue;
        bins[Math.floor((e.t - start) / binMs)] += e.tokens;
        total += e.tokens;
      }
      vendors[v] = { bins, total };
    }
    for (const [v, l] of Object.entries(this.limits)) {
      vendors[v] = vendors[v] || { bins: new Array(n).fill(0), total: 0 };
      vendors[v].limits = l;
    }
    return { start, end, binMs, vendors };
  }
}

function windowLabel(minutes) {
  if (!minutes) return "limit";
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** Tolerant reader for Claude Code's rate_limits: {five_hour: {used_percentage,
 * resets_at}, seven_day: {...}} and close variants. */
function parseRateLimits(rl) {
  const out = [];
  if (!rl || typeof rl !== "object") return out;
  const names = { five_hour: "5h", seven_day: "7d", seven_day_opus: "7d Opus", seven_day_sonnet: "7d Sonnet" };
  for (const [k, w] of Object.entries(rl)) {
    if (!w || typeof w !== "object") continue;
    let pct = w.used_percentage ?? w.used_percent ?? w.utilization ?? w.percent_used;
    if (typeof pct !== "number") continue;
    if (pct <= 1 && w.utilization !== undefined) pct *= 100; // utilization as a fraction
    let resets = w.resets_at ?? w.reset_at ?? w.resetsAt;
    if (typeof resets === "string") resets = Date.parse(resets);
    else if (typeof resets === "number" && resets < 1e12) resets *= 1000;
    out.push({ label: names[k] || k.replace(/_/g, " "), pct, resetsAt: resets || 0 });
  }
  return out;
}

module.exports = { Usage, parseRateLimits, windowLabel };
