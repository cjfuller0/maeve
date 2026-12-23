const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CodexTurns } = require("../src/main/codex-log");

test("codex's own log says when a turn runs, and how it ended", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-codex-")), "rollout-x.jsonl");
  const ev = (type, more = {}, t = 1) => `${JSON.stringify({ timestamp: new Date(t * 1000).toISOString(), type: "event_msg", payload: { type, ...more } })}\n`;
  const turns = new CodexTurns();
  assert.equal(turns.look(file), null);
  fs.writeFileSync(file, "");
  assert.equal(turns.look(file), null);
  fs.appendFileSync(file, ev("task_started"));
  assert.equal(turns.look(file).working, true);
  // half a line, then the rest; a message that only talks about it doesn't count
  const line = ev("task_complete", { last_agent_message: "Fixed the tëst" }, 5);
  fs.appendFileSync(file, ev("user_message", { message: 'say "type":"task_complete"' }) + line.slice(0, 40));
  assert.equal(turns.look(file).working, true);
  fs.appendFileSync(file, line.slice(40));
  assert.deepEqual(turns.look(file), { working: false, text: "Fixed the tëst", t: 5000 });
  fs.appendFileSync(file, ev("task_started", {}, 6) + ev("turn_aborted", {}, 7));
  assert.deepEqual(turns.look(file), { working: false, text: "", t: 7000, stopped: true });
  // a long log: only its end is read
  fs.writeFileSync(`${file}2`, ev("task_started") + `${"x".repeat(600 * 1024)}\n` + ev("task_complete", { last_agent_message: "end" }));
  assert.equal(turns.look(`${file}2`).text, "end");
});
