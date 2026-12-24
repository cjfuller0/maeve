const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CICache, summarize, hasWorkflows, readable } = require("../src/main/ci");
const { ciMessage } = require("../src/shared/land");

const run = (o) => ({
  databaseId: 1, workflowName: "CI", status: "completed", conclusion: "success", headSha: "aaaaaaaaaa",
  event: "push", url: "https://github.com/o/r/actions/runs/1", createdAt: "2026-01-02T00:00:00Z", ...o,
});
const step = (name, status, conclusion = "") => ({ name, status, conclusion });

test("only the newest commit's runs count, and the latest of each workflow", () => {
  assert.equal(summarize([]), null);
  const s = summarize([
    run({ headSha: "old", conclusion: "failure", createdAt: "2026-01-01T00:00:00Z" }),
    run({ conclusion: "failure", createdAt: "2026-01-02T00:00:00Z" }),
    run({ createdAt: "2026-01-02T01:00:00Z" }),
  ]);
  assert.equal(s.state, "passed");
});

test("the same commit on main counts, and a job's failure before the run is over", () => {
  const jobs = [{ name: "mac", status: "completed", conclusion: "failure", steps: [step("Unit tests", "completed", "failure")] }, { name: "linux", status: "in_progress", steps: [] }];
  const s = summarize([run({ headBranch: "topic" }), run({ headBranch: "main", status: "in_progress", conclusion: "", createdAt: "2026-01-02T00:01:00Z", url: "main-url" })], jobs, "topic");
  assert.deepEqual([s.state, s.detail, s.url], ["failed", "on main · mac › Unit tests · 1 still going", "main-url"]);
});

test("a failure outranks what is still running, and says where", () => {
  const s = summarize(
    [run({ status: "in_progress", conclusion: "" }), run({ workflowName: "Lint", conclusion: "failure", url: "lint-url" })],
    [{ name: "eslint", status: "completed", conclusion: "failure", steps: [step("Set up job", "completed", "success"), step("Run eslint", "completed", "failure")] }],
  );
  assert.equal(s.state, "failed");
  assert.equal(s.url, "lint-url");
  assert.equal(s.detail, "eslint › Run eslint");
});

test("a run in progress shows its jobs and current step", () => {
  const s = summarize([run({ status: "in_progress", conclusion: "" })], [
    { name: "test (mac)", status: "completed", conclusion: "success", steps: [] },
    { name: "test (linux)", status: "in_progress", conclusion: "", steps: [step("Checkout", "completed", "success"), step("Unit tests", "in_progress"), step("Build", "pending")] },
  ]);
  assert.equal(s.state, "running");
  assert.equal(s.detail, "1/2 jobs · Unit tests");
});

test("queued, waiting, skipped and cancelled runs", () => {
  const state = (o) => summarize([run(o)]).state;
  assert.equal(state({ status: "queued", conclusion: "" }), "queued");
  assert.equal(state({ status: "waiting", conclusion: "" }), "waiting");
  assert.equal(state({ conclusion: "skipped" }), "passed");
  assert.equal(state({ conclusion: "cancelled" }), "cancelled");
  assert.equal(state({ conclusion: "timed_out" }), "failed");
});

test("repos without workflows are never looked up; the others once at a time", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-ci-"));
  let updated;
  const done = new Promise((r) => (updated = r));
  const ci = new CICache("gh", () => updated());
  let calls = 0;
  ci.run = async () => { calls++; return [run()]; };
  assert.equal(ci.get(root, "main"), null);
  assert.equal(calls, 0);
  fs.mkdirSync(path.join(root, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(root, ".github", "workflows", "ci.yml"), "name: CI\n");
  assert.ok(hasWorkflows(root));
  ci.get(root, "main");
  ci.get(root, "main");
  await done;
  assert.equal(ci.get(root, "main").state, "passed");
  assert.equal(calls, 2); // the branch, and its commit elsewhere
  fs.rmSync(root, { recursive: true });
});

const line = (s) => `mac\tUnit tests\t2026-01-02T03:04:05.1234567Z ${s}`;

test("a log: the failures wherever they are, and the end up to the last error", () => {
  const many = Array.from({ length: 300 }, (_, i) => `ok ${i}`);
  const log = ["\ufeff##[group]Run npm test", ...many, "not ok 301 - adds up", "  error: 'expected 2'", ...many, "\x1b[31mlast words\x1b[0m", "##[error]Process completed with exit code 1.", "Post job cleanup."].map(line).join("\r\n");
  const text = readable(log);
  assert.match(text, /not ok 301 - adds up\n {2}error: 'expected 2'\nok 0/);
  assert.match(text, /\[…\]\n[\s\S]*last words\nError: Process completed with exit code 1\.$/);
  assert.doesNotMatch(text, /cleanup|group|2026-|\x1b/);
  assert.ok(text.split("\n").length < 60);
  for (const l of ["src/a.ts(3,1): error TS2304: Cannot find name", "FAILED tests/test_a.py::test_b - assert 1", "E   assert 1 == 2", "--- FAIL: TestX (0.00s)", "error[E0308]: mismatched types", "  ● sum › adds", "AssertionError: no", "a.c:3:9: error: expected ;", "  3:1  error  Missing semicolon"]) {
    assert.ok(readable([l, ...many].map(line).join("\n")).startsWith(l.trim()), l);
  }
  assert.ok(readable(Array.from({ length: 5000 }, () => line(`Error: ${"x".repeat(900)}`)).join("\n")).length < 13_000);
  assert.equal(readable(""), "");
});

test("what failed for a commit: every run's jobs, and a second way to a log", async () => {
  const c = new CICache("gh", () => {});
  const asked = [];
  c.text = async (args) => {
    asked.push(args.join(" "));
    if (args[1] === "list") return JSON.stringify([run({ conclusion: "failure" }), run({ databaseId: 2, workflowName: "Lint", status: "in_progress", conclusion: "" }), run({ databaseId: 3, workflowName: "Bad", conclusion: "startup_failure" }), run({ databaseId: 4, workflowName: "Fine" })]);
    if (args.includes("--json")) {
      const id = args[args.indexOf("--json") - 1];
      return JSON.stringify({ jobs: id === "3" ? [] : [{ databaseId: 10 * id, name: "mac", status: "completed", conclusion: "failure", steps: [step("Test", "completed", "failure")] }, { databaseId: 99, name: "ok", status: "completed", conclusion: "success" }] });
    }
    if (args.includes("10")) return line("not ok 1");
    if (args[0] === "api") return "2026-01-02T03:04:05Z lint says no";
    throw new Error("still in progress");
  };
  c.run = async (args) => JSON.parse(await c.text(args));
  const f = await c.failures("https://github.com/o/r/actions/runs/1", "aaaaaaaaaa");
  assert.deepEqual(f.map((x) => [x.workflow, x.job, x.step, x.log]), [["CI", "mac", "Test", "not ok 1"], ["Lint", "mac", "Test", "lint says no"], ["Bad", null, null, null]]);
  assert.ok(asked.includes("api --hostname github.com repos/o/r/actions/jobs/20/logs"));
  await assert.rejects(c.failures("https://evil.example/x", "aaaaaaaaaa"), /no GitHub run/);
  await assert.rejects(c.failures("https://github.com/o/r/actions/runs/1", "--web"), /no GitHub run/);
  const m = ciMessage("aaaaaaaaaa", [{ ...f[0], log: "a\x1b[201~\rrm -rf" }, f[2]]);
  assert.match(m, /commit aaaaaaa [\s\S]*CI › mac › Test[\s\S]*--job 10 --log-failed\)[\s\S]*== Bad\n\(for the log: gh run view --repo o\/r 3\)/);
  assert.doesNotMatch(m, /[\x1b\r]/);
});
