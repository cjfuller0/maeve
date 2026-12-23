const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { History } = require("../src/main/history");

test("past conversations: titles, folders, and which have the words", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-history-"));
  const put = (file, rows, t) => {
    const f = path.join(home, file);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
    fs.utimesSync(f, t, t);
  };
  const user = (content, more) => ({ type: "user", cwd: "/w/app", message: { content }, ...more });
  put(".claude/projects/-w-app/aaaa.jsonl", [user("<command-name>/clear</command-name>"), user("fix the \"login\" page\nplease"), { type: "assistant", message: { content: "x".repeat(300_000) } }, { type: "ai-title", aiTitle: "Old" }, { type: "ai-title", aiTitle: "Login page" }], 300);
  put(".claude/projects/-w-app/bbbb.jsonl", [user([{ type: "text", text: "only a prompt" }]), "{cut off"], 200);
  put(".claude/projects/-w-app/cccc.jsonl", [{ type: "summary" }], 400);
  put(".claude/projects/-w-app/aaaa/subagents/agent-1.jsonl", [user("fix the login")], 500);
  put(".codex/sessions/2026/12/23/rollout-1.jsonl", [{ type: "session_meta", payload: { id: "dddd", cwd: "/w/other" } }, { type: "event_msg", payload: { type: "user_message", message: "ünïcode login" } }], 100);
  const h = new History(home);
  const brief = async (q) => (await h.search(q)).map((x) => [x.vendor, x.id, x.title, x.cwd]);
  const a = ["claude", "aaaa", "Login page", "/w/app"], b = ["claude", "bbbb", "only a prompt", "/w/app"], d = ["codex", "dddd", "ünïcode login", "/w/other"];
  assert.deepEqual(await brief(""), [a, b, d]);
  assert.deepEqual(await brief("LOGIN"), [a, d]);
  assert.deepEqual(await brief('"login" page\nplease'), [a]);
  assert.deepEqual(await brief("--help"), []);
  assert.deepEqual(await new History(path.join(home, "none")).search("x"), []);
  fs.rmSync(home, { recursive: true });
});
