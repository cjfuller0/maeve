const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CICache, summarize, hasWorkflows } = require("../src/main/ci");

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
