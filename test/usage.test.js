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

test("claude: counts input + cache writes + output, once per message, not cache reads", async () => {
  const { h, proj } = home();
  const u = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 99999, output_tokens: 5 };
  fs.writeFileSync(path.join(proj, "s.jsonl"), [claudeLine(30, "a", u), claudeLine(30, "a", u), claudeLine(5, "b", u), ""].join("\n"));
  const us = new Usage({ home: h, now: () => NOW });
  await us.scan();
  const s = us.summary();
  assert.equal(s.vendors.claude.total, 230);
  assert.equal(s.vendors.claude.bins.reduce((a, b) => a + b), 230);
  assert.equal(s.vendors.claude.bins.length, 30);
});

test("claude: incremental reads pick up appended lines, and a partial line waits", async () => {
  const { h, proj } = home();
  const f = path.join(proj, "s.jsonl");
  const u = { input_tokens: 1, output_tokens: 1 };
  fs.writeFileSync(f, claudeLine(10, "a", u) + "\n" + claudeLine(9, "b", u).slice(0, 20));
  const us = new Usage({ home: h, now: () => NOW });
  await us.scan();
  assert.equal(us.summary().vendors.claude.total, 2);
  fs.appendFileSync(f, claudeLine(9, "b", u).slice(20) + "\n");
  await us.scan();
  assert.equal(us.summary().vendors.claude.total, 4);
});

test("codex: counts increases of the cumulative totals, ignores repeats, reads rate limits", async () => {
  const { h, day } = home();
  const t1 = { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50, total_tokens: 1050 };
  const t2 = { input_tokens: 3000, cached_input_tokens: 2000, output_tokens: 150, total_tokens: 3150 };
  const rl = { primary: { used_percent: 42, window_minutes: 300, resets_at: NOW / 1000 + 3600 },
    secondary: { used_percent: 7, window_minutes: 10080, resets_at: NOW / 1000 + 86400 } };
  fs.writeFileSync(path.join(day, "rollout-x.jsonl"), [codexLine(20, t1, rl), codexLine(20, t1, rl), codexLine(3, t2, rl), ""].join("\n"));
  const us = new Usage({ home: h, now: () => NOW });
  await us.scan();
  const s = us.summary();
  // (1000-600+50) + ((3000-2000+150) - (1000-600+50))
  assert.equal(s.vendors.codex.total, 1150);
  assert.deepEqual(s.vendors.codex.limits.windows.map((w) => [w.label, w.pct]), [["5h", 42], ["7d", 7]]);
});

test("events older than the window stay out of the chart", async () => {
  const { h, proj } = home();
  fs.writeFileSync(path.join(proj, "s.jsonl"), claudeLine(6 * 60, "old", { output_tokens: 9 }) + "\n");
  const us = new Usage({ home: h, now: () => NOW });
  await us.scan();
  assert.equal(us.summary().vendors.claude.total, 0);
});

test("parseRateLimits reads Claude-style windows", () => {
  const w = parseRateLimits({ five_hour: { used_percentage: 31.5, resets_at: 1797900000 }, seven_day: { utilization: 0.12 } });
  assert.deepEqual(w.map((x) => [x.label, Math.round(x.pct)]), [["5h", 32], ["7d", 12]]);
  assert.equal(w[0].resetsAt, 1797900000 * 1000);
  assert.deepEqual(parseRateLimits(null), []);
});

test("vendors compared over a week: share of tokens, sessions, and the period's edges", async () => {
  const { h, proj, day } = home();
  const line = (minAgo, id, sessionId, tokens) => JSON.stringify({ ...JSON.parse(claudeLine(minAgo, id, { output_tokens: tokens })), sessionId });
  const DAY = 24 * 60;
  fs.writeFileSync(path.join(proj, "s.jsonl"), [
    line(10, "a", "one", 100), line(2 * DAY, "b", "two", 200), line(12 * DAY, "c", "three", 1000), ""].join("\n"));
  fs.writeFileSync(path.join(day, "rollout-x.jsonl"), codexLine(20, { input_tokens: 80, output_tokens: 20, total_tokens: 100 }) + "\n");
  const us = new Usage({ home: h, now: () => NOW });
  assert.equal(us.summary("7d").vendors.claude.share, 0); // nothing read yet: no NaN
  await us.scan();
  const w = us.summary("7d");
  assert.equal(w.total, 400);
  assert.deepEqual([w.vendors.claude.share, w.vendors.claude.sessions], [0.75, 2]);
  assert.deepEqual([w.vendors.codex.share, w.vendors.codex.sessions], [0.25, 1]);
  assert.equal(w.vendors.claude.bins.length, 28);
  assert.equal(us.summary("30d").vendors.claude.total, 1300);
  assert.equal(us.summary("5h").vendors.claude.total, 100);
});

test("a line longer than one read is still counted", async () => {
  const { h, proj } = home();
  const big = JSON.stringify({ ...JSON.parse(claudeLine(5, "big", { output_tokens: 3 })), pad: "é".repeat(1_500_000) });
  fs.writeFileSync(path.join(proj, "s.jsonl"), `${big}\n${claudeLine(4, "z", { output_tokens: 4 })}\n`);
  const us = new Usage({ home: h, now: () => NOW });
  await us.scan();
  assert.equal(us.summary().vendors.claude.total, 7);
});

test("claude's limits are back after a restart only while they must still be right", async () => {
  const { h, proj } = home();
  const file = path.join(h, "limits.json");
  const who = (id) => fs.writeFileSync(path.join(h, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: id, organizationUuid: "o" } }));
  const MIN = 60_000;
  who("me");
  fs.writeFileSync(path.join(proj, "s.jsonl"), `${claudeLine(1, "a", { output_tokens: 1 })}\n`);
  const first = new Usage({ home: h, now: () => NOW, file });
  const rl = (pct) => ({ five_hour: { used_percentage: pct, resets_at: (NOW + 5 * MIN) / 1000 }, seven_day: { used_percentage: 7, resets_at: (NOW + 9000 * MIN) / 1000 } });
  first.setLimits("claude", rl(41));
  first.setLimits("claude", rl(42));
  await first.saving;
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /"me"/);
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  // started again so many minutes later: what it shows
  const later = async (min) => {
    const us = new Usage({ home: h, now: () => NOW + min * MIN, file });
    assert.equal(us.summary().vendors.claude.limits, undefined, "not before the logs are read");
    await us.scan();
    return us.summary().vendors.claude.limits?.windows.map((w) => [w.label, w.pct]);
  };
  assert.deepEqual(await later(1), [["5h", 42], ["7d", 7]]);
  assert.deepEqual(await later(6), [["7d", 7]], "the 5 hours started again");
  assert.equal(await later(16), undefined, "too long ago");
  assert.equal(await later(-1), undefined, "the clock was changed");
  who("someone else");
  assert.equal(await later(1), undefined, "another account");
  fs.rmSync(path.join(h, ".claude.json"));
  assert.equal(await later(1), undefined, "it can't be told whose");
  who("me");
  fs.appendFileSync(path.join(proj, "s.jsonl"), `${claudeLine(-0.5, "b", { output_tokens: 1 })}\n`);
  assert.equal(await later(1), undefined, "used since");
  fs.writeFileSync(file, "{");
  assert.equal(await later(1), undefined, "damaged");
  // and one on show goes when its time is up
  let now = NOW;
  const on = new Usage({ home: h, now: () => now });
  on.setLimits("claude", rl(42));
  now += 6 * MIN;
  assert.deepEqual(on.summary().vendors.claude.limits.windows.map((w) => w.label), ["7d"]);
});

test("an idle Claude's old limits don't replace another's newer ones", () => {
  let now = NOW;
  const us = new Usage({ home: home().h, now: () => now });
  const send = (from, pct, resets = 100) => { now += 1000; us.setLimits("claude", { seven_day: { used_percentage: pct, resets_at: NOW / 1000 + resets * 3600 } }, undefined, from); };
  const seen = () => us.summary().vendors.claude.limits;
  send("idle", 49);
  send("busy", 50);
  const { t } = seen();
  send("idle", 49);
  assert.deepEqual([seen().windows[0].pct, seen().t], [50, t], "old, and not as of now");
  send("another", 48);
  assert.equal(seen().windows[0].pct, 50);
  send("busy", 50);
  assert.equal(seen().t, now, "the same again is as of now");
  send("idle", 51);
  assert.equal(seen().windows[0].pct, 51);
  send("busy", 3);
  assert.equal(seen().windows[0].pct, 3, "new from that terminal: the limits were lifted");
  send("busy", 1, 268);
  assert.equal(seen().windows[0].pct, 1, "a new week");
  send("idle", 51);
  assert.equal(seen().windows[0].pct, 1, "last week's");
});
