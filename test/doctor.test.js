const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { examine, report } = require("../src/shared/doctor");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-"));
const now = Date.parse("2026-12-24T00:00:00Z");
/** has: {program: what it prints, or [exit code, text]} by "program args". */
const look = (has, more = {}) => examine({
  home, env: {}, now, platform: "linux", find: (n) => (Object.keys(has).some((k) => k.split(" ")[0] === n) ? n : null),
  run: async (f, args) => { const r = has[`${f} ${args.join(" ")}`] ?? ""; return Array.isArray(r) ? { code: r[0], out: r[1] } : { code: 0, out: r }; }, ...more,
}).then((all) => Object.fromEntries(all.map((x) => [x.id, x])));

test("doctor: nothing here at all", async () => {
  const r = await look({});
  assert.deepEqual([r.agents.state, r.git.state, r.gh.state, r.tailscale.state, r.claude.state], ["bad", "bad", "off", "off", "off"]);
  assert.match(r.claude.fix, /claude-code/);
});

test("doctor: signed in, not, and only says so", async () => {
  const good = { "git --version": "git version 2.43.0", "git config --get user.email": "a@b\n", "gh auth status": "ok", "claude auth status": '{ "loggedIn": true }', "codex login status": "Logged in using ChatGPT", "tailscale status --json": '{"BackendState": "Running"}' };
  fs.mkdirSync(path.join(home, ".codex"));
  const used = (at) => fs.writeFileSync(path.join(home, ".codex/auth.json"), JSON.stringify({ tokens: {}, last_refresh: at }));
  used("2026-12-20T00:00:00Z");
  let r = await look(good);
  assert.ok(Object.values(r).every((x) => ["ok", "off"].includes(x.state)), JSON.stringify(r));
  assert.match(report(Object.values(r)), /✓ Codex[\s\S]*All good\./);
  used("2026-08-20T00:00:00Z");
  r = await look({ ...good, "git --version": "git version 2.34.1", "git config --get user.email": [1, ""], "gh auth status": [1, "no"], "claude auth status": [1, '{"loggedIn": false}'] });
  assert.match(r.codex.text, /renewed 126 days ago/);
  assert.deepEqual([r.codex, r.claude, r.gh, r.git, r["git-name"]].map((x) => x.state), Array(5).fill("warn"));
  assert.match(report(Object.values(r)), /5 things to look at/);
  assert.doesNotMatch(JSON.stringify(r), /a@b/);
});
