const test = require("node:test");
const assert = require("node:assert/strict");
const { testCommands, readRun, TestRuns, failing } = require("../src/shared/tests");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { readLine, TicketWatch } = require("../src/main/tickets");

test("which commands run tests", () => {
  const cores = (c) => testCommands(c).map((x) => x.core);
  for (const [c, want] of [
    ["npm test", "npm test"], ["npm run test:unit -- --bail", "npm run test:unit -- --bail"], ["cd x && CI=1 timeout -k 2 60 npx jest a.test.js 2>&1 | tail -5", "jest a.test.js"],
    ["uv run pytest -q > out.txt", "pytest -q"], [".venv/bin/python3 -m pytest tests/a.py::b", "python3 -m pytest tests/a.py::b"], ["node --test test/a.js", "node --test test/a.js"],
    ["cargo test", "cargo test"], ["go test ./...", "go test ./..."], ["make -j4 && make test", "make test"], ["./gradlew clean test", "gradlew clean test"], ["(npm test; echo done)", "npm test"], ["npm test & wait", "npm test"],
  ]) assert.deepEqual(cores(c), [want], c);
  for (const c of ["npm install", "echo npm test", "cat test.js", "git commit -m 'npm test'", "npm run testing-server", "pytest --version", "vim test/a.test.js", "cat > a.sh <<E\nnpm test\nE", "vitest --watch"]) assert.deepEqual(cores(c), [], c);
  assert.deepEqual(testCommands("pytest -q")[0].whole, true);
  assert.deepEqual(testCommands("pytest tests/a.py")[0].whole, false);
});

test("how they went", () => {
  const went = (...a) => { const r = readRun(...a); return r && (r.ok ? "ok" : r.count ?? "failed"); };
  for (const [want, ...a] of [
    ["ok", "npm test", "# pass 9\n# fail 0\n", 0], [2, "npm test 2>&1 | tail", "# pass 9\n# fail 2\n", 0], [1, "npm test", "ℹ pass 1\nℹ fail 1", 1],
    ["ok", "npm test > a.log; grep -E '^# ' a.log | tr '\\n' ' '", "a.log # pass 136 # fail 0 # skipped 3 \nb.log # pass 1 # fail 0 ", 0], [2, "npm test | tr '\\n' ' '", "# pass 9 # fail 2 # skipped 0", 0],
    [3, "jest", "Tests:       3 failed, 1 skipped, 10 passed, 14 total", 1], ["ok", "npx jest | tail -4", "Tests:       10 passed, 10 total", 0],
    [1, "vitest run", " Test Files  1 failed (1)\n      Tests  \x1b[31m1 failed\x1b[39m | 3 passed (4)", 1], ["ok", "vitest run | cat", "      Tests  4 passed (4)", 0],
    [2, "pytest", "FAILED a.py::x\n====== 2 failed, 5 passed in 0.31s ======", 1], ["ok", "pytest -q | tail -1", "5 passed in 0.31s", 0],
    [1, "cargo test", "test result: ok. 4 passed; 0 failed; 0 ignored\ntest result: FAILED. 3 passed; 1 failed; 0 ignored", 101], ["failed", "go test ./...", "ok  \ta/b\t0.1s\n--- FAIL: TestX (0.00s)\nFAIL\ta/c\t0.2s", 1], ["ok", "go test ./... | cat", "ok  \ta/b\t0.1s", 0],
    [1, "mocha", "  3 passing (9ms)\n  1 failing\n", 1], ["ok", "make test", "", 0], ["failed", "make test", "", 2], ["failed", "npm test", "# fail 0\ncoverage too low", 1],
    // it doesn't say: what ran last isn't the tests, or it never ran
    [null, "npm test | grep nothing", "", 1], [null, "npm test; echo hi", "hi", 0], [null, "npm test", "", 130], [null, "pytest", "command not found", 127], [null, "ls", "", 1],
  ]) assert.equal(went(...a), want, JSON.stringify(a));
});

test("a failure stays until the same tests, or all of them, pass", () => {
  const now = 1e12;
  const runs = new TestRuns();
  const at = (passed) => failing(runs.list(), now, passed)?.core || null;
  runs.add("pytest tests/a.py", "", 1, now - 5000);
  assert.equal(at(), "pytest tests/a.py");
  runs.add("pytest tests/b.py", "", 0, now - 4000);
  assert.equal(at(), "pytest tests/a.py", "others passing doesn't help");
  assert.equal(at(now - 1000), null, "CI has passed since");
  runs.add("pytest tests/a.py 2>&1 | tail -3", "3 passed in 0.1s", 0, now - 3000);
  assert.equal(at(), null);
  runs.add("pytest tests/c.py", "", 1, now - 2000);
  runs.add("npm test", "", 0, now - 1000);
  assert.equal(at(), null);
  runs.add("cargo test", "", 1, now - 13 * 3600_000);
  assert.equal(at(), null, "long ago");
});

test("tests in Claude Code's and Codex's logs", () => {
  const got = [];
  const tests = new Map();
  const read = (d) => readLine(JSON.stringify({ timestamp: "2026-01-01T00:00:00Z", ...d }), new Set(), () => {}, () => {}, tests, (command, output, code, t) => got.push([command, code, t]));
  const use = (id, command) => read({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
  const result = (id, content, is_error = false) => read({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
  use("a", "npm test"); result("a", "Exit code 1\n# fail 1", true);
  use("b", "pytest"); result("b", [{ type: "text", text: "3 passed in 1s" }]);
  use("c", "npm test"); result("c", "The user doesn't want to proceed with this tool use.", true);
  use("d", "npm test"); result("d", "Command running in background with ID: x");
  use("e", "ls"); result("e", "x");
  read({ type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "f", arguments: JSON.stringify({ cmd: "cargo test" }) } });
  read({ type: "response_item", payload: { type: "function_call_output", call_id: "f", output: "Wall time: 1\nProcess exited with code 101\nOutput:\n" } });
  read({ type: "response_item", payload: { type: "function_call", name: "shell", call_id: "g", arguments: JSON.stringify({ command: ["bash", "-lc", "go test ./..."] }) } });
  read({ type: "response_item", payload: { type: "function_call_output", call_id: "g", output: JSON.stringify({ output: "ok", metadata: { exit_code: 0 } }) } });
  const t = Date.parse("2026-01-01T00:00:00Z");
  assert.deepEqual(got, [["npm test", 1, t], ["pytest", 0, t], ["cargo test", 101, t], ["go test ./...", 0, t]]);
  assert.equal(tests.size, 0);
});

test("a long log is read in part: a failure from before the gap says nothing about now", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-"));
  const dir = path.join(home, ".claude", "projects", "-p");
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const ran = (id, minAgo, out) => [
    { type: "assistant", timestamp: new Date(now - minAgo * 60_000).toISOString(), message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", timestamp: new Date(now - minAgo * 60_000).toISOString(), message: { content: [{ type: "tool_result", tool_use_id: id, content: out }] } },
  ].map((x) => `${JSON.stringify(x)}\n`).join("");
  const filler = (mb) => `${JSON.stringify({ type: "x", text: "x".repeat(1000) })}\n`.repeat(mb * 1024);
  const sees = async (name, text) => {
    fs.writeFileSync(path.join(dir, `${name}.jsonl`), text);
    const watch = new TicketWatch(null, home);
    await watch.look([{ id: "p", claude: name, agent: "claude" }]);
    return failing(watch.runs.p, now)?.count ?? null;
  };
  const failed = ran("a", 60, "# fail 1"), passed = ran("b", 50, "# fail 0");
  assert.equal(await sees("aaaaaaaa", failed), 1);
  assert.equal(await sees("bbbbbbbb", failed + filler(3) + passed + filler(8)), null, "put right in the part left out");
  assert.equal(await sees("cccccccc", filler(9) + ran("c", 5, "# fail 2")), 2, "a late one counts");
});
