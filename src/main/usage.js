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
const { createHash } = require("crypto");

const HOUR = 3600_000;
const KEEP_MS = 31 * 24 * HOUR;
const PIECE = 1 << 20;
const FRESH_MS = HOUR / 4; // how long limits from before a restart are believed

/** The periods to look at: how long, and how wide the chart's bars are. */
const PERIODS = {
  "5h": { spanMs: 5 * HOUR, binMs: HOUR / 6 },
  "24h": { spanMs: 24 * HOUR, binMs: HOUR },
  "7d": { spanMs: 7 * 24 * HOUR, binMs: 6 * HOUR },
  "30d": { spanMs: 30 * 24 * HOUR, binMs: 24 * HOUR },
};

class Usage {
  /** file: where to keep Claude's limits for the next start; without it they aren't kept. */
  constructor({ home = os.homedir(), now = () => Date.now(), file = null } = {}) {
    this.home = home;
    this.file = file;
    this.saving = null;
    this.sent = new Map(); // "vendor terminal" -> the limits it sent last
    this.now = now;
    this.files = new Map(); // path -> {offset, size, codexTotal}
    this.events = { claude: [], codex: [] }; // [{t, tokens, session}]
    this.seen = new Set(); // claude message ids
    this.limits = {}; // vendor -> {t, windows: [{label, pct, resetsAt}]}
  }

  // ---- scanning
  async scan() {
    const since = this.now() - KEEP_MS;
    for (const f of this._claudeFiles(since)) await this._read(f, '"usage"', (line) => this._claudeLine(line, f));
    for (const f of this._codexFiles(since)) await this._read(f, "token_count", (line, st) => this._codexLine(line, st, f));
    for (const v of Object.keys(this.events)) this.events[v] = this.events[v].filter((e) => e.t >= since);
    if (!this.restored) this._restore(); // now that the logs say what was used since
    this.restored = true;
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
    for (let back = 0; back <= KEEP_MS / (24 * HOUR); back++) {
      const d = new Date(this.now() - back * 86400_000);
      const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"),
        String(d.getDate()).padStart(2, "0"));
      out.push(...this._recent(dir, since, 0));
    }
    return [...new Set(out)];
  }

  /** Parse what was appended to a file since last time, a piece at a time with a pause
   * between pieces: a first look at weeks of logs mustn't freeze the terminals. */
  async _read(file, marker, onLine) {
    let st = this.files.get(file);
    if (!st) this.files.set(file, (st = { offset: 0, size: 0, codexTotal: null }));
    let fd;
    try {
      fd = await fs.promises.open(file, "r");
    } catch {
      return;
    }
    try {
      const { size } = await fd.stat();
      if (size < st.offset) Object.assign(st, { offset: 0, size: 0, codexTotal: null }); // rewritten
      if (size === st.size) return;
      let want = PIECE;
      while (st.offset < size) {
        const { bytesRead, buffer } = await fd.read(Buffer.alloc(Math.min(want, size - st.offset)), 0, null, st.offset);
        const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
        if (!end) {
          if (!bytesRead || st.offset + bytesRead >= size) break; // partial last line: finish it next scan
          want *= 2; // a line longer than the piece
          continue;
        }
        st.offset += end;
        want = PIECE;
        for (const line of buffer.toString("utf8", 0, end).split("\n")) {
          if (!line.includes(marker)) continue;
          try {
            onLine(JSON.parse(line), st);
          } catch {
            /* not JSON */
          }
        }
        await new Promise((r) => setImmediate(r));
      }
      st.size = size;
    } finally {
      await fd.close();
    }
  }

  _claudeLine(d, file) {
    const u = d?.message?.usage;
    if (d?.type !== "assistant" || !u || !d.timestamp) return;
    const id = d.message.id || d.requestId;
    if (id) {
      if (this.seen.has(id)) return; // one message is logged once per content block
      this.seen.add(id);
    }
    const tokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
    const t = Date.parse(d.timestamp);
    if (tokens > 0 && t) this.events.claude.push({ t, tokens, session: d.sessionId || file });
  }

  _codexLine(d, st, file) {
    const p = d?.payload;
    if (d?.type !== "event_msg" || p?.type !== "token_count") return;
    const t = Date.parse(d.timestamp);
    const tot = p.info?.total_token_usage;
    if (tot && t) {
      // the same totals are often reported twice: count increases only
      const fresh = (x) => (x.input_tokens || 0) - (x.cached_input_tokens || 0) + (x.output_tokens || 0);
      const prev = st.codexTotal;
      const delta = prev ? fresh(tot) - fresh(prev) : fresh(tot);
      if ((!prev || tot.total_tokens > prev.total_tokens) && delta > 0) this.events.codex.push({ t, tokens: delta, session: file });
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
  setLimits(vendor, rateLimits, t = this.now(), from = "") {
    const windows = parseRateLimits(rateLimits);
    if (!windows.length || this._old(vendor, windows, from)) return;
    this.limits[vendor] = { t, windows };
    if (vendor === "claude" && this.file) this.saving = Promise.resolve(this.saving).then(() => this._save());
  }

  /** Each Claude sends the limits of its own last answer, again and again: one that was idle
   * must not put its old ones over another's. Use only goes up until a window starts again,
   * so lower ones are old, unless they are new from that terminal (limits can be lifted). */
  _old(vendor, windows, from) {
    const key = `${vendor} ${from}`;
    const now = JSON.stringify(windows);
    const before = this.sent.get(key);
    this.sent.set(key, now);
    if (before !== undefined && before !== now) return false;
    return windows.some((w) => {
      const had = this.limits[vendor]?.windows.find((x) => x.label === w.label);
      if (!had?.resetsAt || !w.resetsAt) return false;
      const later = w.resetsAt - had.resetsAt;
      return Math.abs(later) < HOUR / 6 ? w.pct < had.pct : later < 0;
    });
  }

  /** Whose limits they are, without saying who; null if that can't be told. */
  _account() {
    try {
      const { accountUuid, organizationUuid } = JSON.parse(fs.readFileSync(path.join(this.home, ".claude.json"), "utf8")).oauthAccount;
      return accountUuid ? createHash("sha256").update(`${accountUuid} ${organizationUuid}`).digest("hex").slice(0, 16) : null;
    } catch {
      return null;
    }
  }

  async _save() {
    const l = this.limits.claude;
    if (l === this.saved) return; // a later one went with the last
    this.saved = l;
    try {
      await fs.promises.writeFile(`${this.file}.new`, JSON.stringify({ ...l, account: this._account() }), { mode: 0o600 });
      await fs.promises.rename(`${this.file}.new`, this.file);
    } catch (e) {
      console.error("maeve: could not keep the usage limits:", e.message);
    }
  }

  /** Claude's limits from before a restart, but only while they must still be right: just
   * read, for this account, and nothing used here since. What another computer uses can't
   * be seen, so they are never believed for long. */
  _restore() {
    if (!this.file || this.limits.claude) return;
    let l;
    try {
      l = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return; // none yet
    }
    const age = this.now() - l?.t;
    if (!(age >= 0 && age <= FRESH_MS) || !Array.isArray(l.windows)) return;
    if (!l.account || l.account !== this._account()) return;
    if (this.events.claude.some((e) => e.t > l.t)) return;
    const windows = l.windows.filter((w) => typeof w?.label === "string" && Number.isFinite(w.pct) && w.resetsAt > this.now());
    if (windows.length) this.limits.claude = { t: l.t, windows };
  }

  // ---- summary for the chart
  /** Tokens per vendor over a period: binned, in total, as a share of all vendors'
   * tokens, and in how many sessions; plus plan limits. */
  summary(period = "5h") {
    const { spanMs, binMs } = PERIODS[period];
    // bars start on local clock time: a day's bar is the user's day, not UTC's
    const tz = new Date(this.now()).getTimezoneOffset() * 60_000;
    const end = Math.ceil((this.now() - tz) / binMs) * binMs + tz;
    const start = end - spanMs;
    const n = Math.round(spanMs / binMs);
    const vendors = {};
    for (const [v, evs] of Object.entries(this.events)) {
      const bins = new Array(n).fill(0);
      const sessions = new Set();
      let total = 0;
      for (const e of evs) {
        if (e.t < start || e.t >= end) continue;
        bins[Math.floor((e.t - start) / binMs)] += e.tokens;
        total += e.tokens;
        sessions.add(e.session);
      }
      vendors[v] = { bins, total, sessions: sessions.size };
    }
    for (const [v, l] of Object.entries(this.limits)) {
      vendors[v] = vendors[v] || { bins: new Array(n).fill(0), total: 0, sessions: 0 };
      // one that has started again since is not known any more
      vendors[v].limits = { ...l, windows: l.windows.filter((w) => !w.resetsAt || w.resetsAt > this.now()) };
    }
    const total = Object.values(vendors).reduce((s, v) => s + v.total, 0);
    for (const v of Object.values(vendors)) v.share = total ? v.total / total : 0;
    return { period, start, end, binMs, total, vendors };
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

module.exports = { Usage, PERIODS, parseRateLimits, windowLabel };
