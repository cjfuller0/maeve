const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Usage, parseRateLimits } = require("../src/main/usage");

const NOW = Date.parse("2026-12-21T12:00:00Z");
const iso = (minAgo) => new Date(NOW - minAgo * 60_000).toISOString();

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-usage-"));
  const proj = path.join(h, ".claude", "projects", "-p");
  fs.mkdirSync(proj, { recursive: true });
  const d = new Date(NOW);
  const day = path.join(h, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"));
  fs.mkdirSync(day, { recursive: true });
  return { h, proj, day };
}

const claudeLine = (minAgo, id, u) => JSON.stringify({
  type: "assistant", timestamp: iso(minAgo), requestId: `req_${id}`, message: { id: `msg_${id}`, usage: u },
});
const codexLine = (minAgo, total, rl) => JSON.stringify({
  timestamp: iso(minAgo), type: "event_msg",
  payload: { type: "token_count", info: { total_token_usage: total, last_token_usage: total }, rate_limits: rl },
});

test("claude: counts input + cache writes + output, once per message, not cache reads", () => {
  const { h, proj } = home();
  const u = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 99999, output_tokens: 5 };
  fs.writeFileSync(path.join(proj, "s.jsonl"), [claudeLine(30, "a", u), claudeLine(30, "a", u), claudeLine(5, "b", u), ""].join("\n"));
  const us = new Usage({ home: h, now: () => NOW });
  us.scan();
  const s = us.summary();
  assert.equal(s.vendors.claude.total, 230);
  assert.equal(s.vendors.claude.bins.reduce((a, b) => a + b), 230);
  assert.equal(s.vendors.claude.bins.length, 30);
});

test("claude: incremental reads pick up appended lines, and a partial line waits", () => {
  const { h, proj } = home();
  const f = path.join(proj, "s.jsonl");
  const u = { input_tokens: 1, output_tokens: 1 };
  fs.writeFileSync(f, claudeLine(10, "a", u) + "\n" + claudeLine(9, "b", u).slice(0, 20));
  const us = new Usage({ home: h, now: () => NOW });
  us.scan();
  assert.equal(us.summary().vendors.claude.total, 2);
  fs.appendFileSync(f, claudeLine(9, "b", u).slice(20) + "\n");
  us.scan();
  assert.equal(us.summary().vendors.claude.total, 4);
});

test("codex: counts increases of the cumulative totals, ignores repeats, reads rate limits", () => {
  const { h, day } = home();
  const t1 = { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50, total_tokens: 1050 };
  const t2 = { input_tokens: 3000, cached_input_tokens: 2000, output_tokens: 150, total_tokens: 3150 };
  const rl = { primary: { used_percent: 42, window_minutes: 300, resets_at: NOW / 1000 + 3600 },
    secondary: { used_percent: 7, window_minutes: 10080, resets_at: NOW / 1000 + 86400 } };
  fs.writeFileSync(path.join(day, "rollout-x.jsonl"), [codexLine(20, t1, rl), codexLine(20, t1, rl), codexLine(3, t2, rl), ""].join("\n"));
  const us = new Usage({ home: h, now: () => NOW });
  us.scan();
  const s = us.summary();
  // (1000-600+50) + ((3000-2000+150) - (1000-600+50))
  assert.equal(s.vendors.codex.total, 1150);
  assert.deepEqual(s.vendors.codex.limits.windows.map((w) => [w.label, w.pct]), [["5h", 42], ["7d", 7]]);
});

test("events older than the window stay out of the chart", () => {
  const { h, proj } = home();
  fs.writeFileSync(path.join(proj, "s.jsonl"), claudeLine(6 * 60, "old", { output_tokens: 9 }) + "\n");
  const us = new Usage({ home: h, now: () => NOW });
  us.scan();
  assert.equal(us.summary().vendors.claude.total, 0);
});

test("parseRateLimits reads Claude-style windows", () => {
  const w = parseRateLimits({ five_hour: { used_percentage: 31.5, resets_at: 1797900000 }, seven_day: { utilization: 0.12 } });
  assert.deepEqual(w.map((x) => [x.label, Math.round(x.pct)]), [["5h", 32], ["7d", 12]]);
  assert.equal(w[0].resetsAt, 1797900000 * 1000);
  assert.deepEqual(parseRateLimits(null), []);
});
