const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { decide } = require("../src/shared/claude-session");
const claude = require("../src/main/claude");

const REAL = "806d21c3-7f14-48fa-8eaf-8e24fda49e58";
const EMPTY = "6db70d41-1e98-497a-be6a-0411140e20f5";
const OTHER = "3a5839b3-31bf-45d9-9c81-a5b072fe6ba4";

test("decide: an empty session never replaces a real one", () => {
  assert.equal(decide(REAL, { sid: EMPTY, ended: false, transcript: false }, false).next, REAL);
});

test("decide: SessionEnd from a hangup or kill keeps the id", () => {
  for (const reason of ["other", undefined, "logout"]) {
    assert.equal(decide(REAL, { sid: REAL, ended: true, reason }, false).next, REAL);
  }
  // even a deliberate exit is ignored while Maeve itself is quitting
  assert.equal(decide(REAL, { sid: REAL, ended: true, reason: "prompt_input_exit" }, true).next, REAL);
});

test("decide: /exit forgets, a new conversation with a transcript is taken", () => {
  assert.equal(decide(REAL, { sid: REAL, ended: true, reason: "prompt_input_exit" }, false).next, null);
  const r = decide(REAL, { sid: OTHER, ended: false, transcript: true }, false);
  assert.deepEqual([r.next, r.changed], [OTHER, true]);
});

test("decide: the first id is accepted when nothing is saved", () => {
  assert.equal(decide(null, { sid: EMPTY, ended: false, transcript: false }, false).next, EMPTY);
});

function fakeHome({ transcripts = [], workers = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-test-"));
  fs.mkdirSync(path.join(home, ".claude", "projects", "-x"), { recursive: true });
  for (const sid of transcripts) fs.writeFileSync(path.join(home, ".claude", "projects", "-x", `${sid}.jsonl`), "{}\n");
  fs.mkdirSync(path.join(home, ".claude", "daemon"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "daemon", "roster.json"), JSON.stringify({ workers }));
  return home;
}

const worker = (sid, surface, pid, startedAt) => ({
  pid, sessionId: sid, startedAt,
  dispatch: { launch: { args: ["--session-id", sid, "--settings", `{"hooks": "maeve claude-hook --surface ${surface} --socket /s"}`] } },
});

test("restore: attaches to the saved session when it is still running, wherever it started", () => {
  const home = fakeHome({ transcripts: [REAL], workers: { "806d21c3": worker(REAL, "b8b34c5b6505", 11, 1) } });
  const cmd = claude.restoreCommand("818d6656a85a", REAL, { home, alive: () => true });
  assert.equal(cmd, `claude attach '806d21c3' || claude --resume '${REAL}'`);
});

test("restore: a live session started from this pane, if it has a conversation", () => {
  const home = fakeHome({
    transcripts: [OTHER],
    workers: { "3a5839b3": worker(OTHER, "aaaaaaaaaaaa", 12, 2), "6db70d41": worker(EMPTY, "aaaaaaaaaaaa", 13, 3) },
  });
  assert.equal(claude.restoreCommand("aaaaaaaaaaaa", null, { home, alive: () => true }),
    `claude attach '3a5839b3' || claude --resume '${OTHER}'`);
});

test("restore: resume a dead session with a transcript; fresh claude for an empty one; nothing for a shell", () => {
  const home = fakeHome({ transcripts: [REAL], workers: { "806d21c3": worker(REAL, "x", 11, 1) } });
  const dead = { home, alive: () => false };
  assert.equal(claude.restoreCommand("aaaaaaaaaaaa", REAL, dead), `claude --resume '${REAL}'`);
  assert.equal(claude.restoreCommand("aaaaaaaaaaaa", EMPTY, dead), "claude");
  assert.equal(claude.restoreCommand("aaaaaaaaaaaa", null, dead), null);
});

test("wrapper passes subcommands straight through and strips its own dir from PATH", () => {
  const w = claude.wrapperScript();
  assert.match(w, /case "\$1" in attach\|agents/);
  assert.match(w, /export PATH\nreal=\$\(command -v claude\)/);
});
