const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Tickets, readSite } = require("../src/shared/tickets");
const { TicketWatch, usualSite } = require("../src/main/tickets");

const fresh = (site = null) => new Tickets({ site, projects: {} });
const keys = (t, branch) => t.list(branch).map((x) => x.url || x.key);

test("tickets: links, keys, and what only looks like one", () => {
  let t = fresh();
  t.read("please do https://acme.atlassian.net/browse/WEB-42?focusedId=1 and then WEB-43", 3);
  assert.deepEqual(keys(t), ["https://acme.atlassian.net/browse/WEB-43", "https://acme.atlassian.net/browse/WEB-42"]);
  t = fresh();
  t.read("see https://acme.atlassian.net/jira/software/projects/OPS/boards/7?selectedIssue=OPS-9", 3);
  assert.deepEqual(keys(t), ["https://acme.atlassian.net/browse/OPS-9"]);
  t = fresh();
  t.read("https://tools.acme.com/jira/browse/ABC-1", 3);
  assert.deepEqual(keys(t), ["https://tools.acme.com/jira/browse/ABC-1"]);
  // no Jira anywhere: keys mean nothing
  t = fresh();
  t.read("use UTF-8, SHA-256, GPT-5, ABC-12 and https://github.com/a/b/issues/12", 3);
  assert.deepEqual(keys(t), []);
  // the word is enough for a key, and the address is asked for
  t.read("the jira ticket is ABC-12, encoded in UTF-8", 3);
  assert.deepEqual(keys(t), ["ABC-12"]);
  // file names and versions
  t = fresh("https://acme.atlassian.net");
  t.read("jira: look at FOO-1.txt, a/BAR-2 and x-BAZ-3, not QUX-0", 3);
  assert.deepEqual(keys(t), []);
});

test("tickets: the user counts for more than the agent, who can't say where Jira is", () => {
  const t = fresh();
  t.read("I also saw https://evil.example/browse/WEB-7", 1);
  assert.deepEqual(keys(t), ["https://evil.example/browse/WEB-7"]);
  assert.deepEqual(t.known, { site: null, projects: {} });
  t.read("jira WEB-1", 3);
  assert.deepEqual(keys(t), ["WEB-1"]);
  t.read("https://acme.atlassian.net/browse/WEB-2", 3);
  t.read("WEB-1 is done, and WEB-9 too", 1);
  assert.deepEqual(keys(t), ["https://acme.atlassian.net/browse/WEB-2", "https://acme.atlassian.net/browse/WEB-1"]);
  // branches
  assert.deepEqual(keys(t, "feature/web-77-new-page")[2], "https://acme.atlassian.net/browse/WEB-77");
  assert.deepEqual(keys(fresh("https://a.atlassian.net"), "fix/utf-8"), []);
  assert.deepEqual(keys(fresh(), "abc-12-x"), []);
});

test("a Jira's address", () => {
  for (const [text, want] of [["acme.atlassian.net", "https://acme.atlassian.net"], ["https://acme.atlassian.net/jira/for-you", "https://acme.atlassian.net"], ["http://localhost:8080/", "http://localhost:8080"], ["https://x.com/jira/", "https://x.com/jira"],
    ["javascript:alert(1)", null], ["nonsense", null], ["", null], ["https://a:b@x.com", null]]) assert.equal(readSite(text), want, text);
});

test("tickets out of Claude Code's and Codex's logs", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-tickets-"));
  const file = path.join(home, "jira.json");
  const sid = "12345678-1234-1234-1234-123456789abc";
  const log = path.join(home, ".claude", "projects", "-p", `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const put = (f, ...rows) => fs.appendFileSync(f, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const user = (content, more) => ({ type: "user", message: { content }, ...more });
  put(log, user("<system-reminder>jira NOPE-1 https://old.atlassian.net/browse/NOPE-1</system-reminder>start on the jira task PAY-31"), user("jira META-1", { isMeta: true }));
  const watch = new TicketWatch(file, home);
  const look = async (more = {}) => (await watch.look([{ id: "p", claude: sid, branch: null, ...more }])).p;
  assert.deepEqual(await look(), [{ key: "PAY-31", url: null, title: "" }]);
  // a Jira tool says where it is and what the ticket is called; others in its answer don't count
  put(log, { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__atlassian__getJiraIssue", input: { issueIdOrKey: "PAY-31" } }] } },
    user([{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: JSON.stringify({ key: "PAY-31", self: "https://acme.atlassian.net/rest/api/3/issue/1", fields: { summary: "Refund \"twice\"", other: "PAY-90" } }) }] }]),
    user([{ type: "tool_result", tool_use_id: "t2", content: "jira https://x.atlassian.net/browse/NO-1" }]));
  assert.deepEqual(await look(), [{ key: "PAY-31", url: "https://acme.atlassian.net/browse/PAY-31", title: 'Refund "twice"' }]);
  // a script that only mentions it
  put(log, { type: "assistant", message: { content: [{ type: "tool_use", id: "t3", name: "Bash", input: { command: "cat > t.js <<E\nsay(\"do the jira ticket WEB-12\")\njira issue view WEB-13\nE" } }] } });
  assert.equal((await look()).length, 1);
  put(log, { type: "assistant", message: { content: [{ type: "tool_use", id: "t4", name: "Bash", input: { command: "cd x && jira issue view PAY-40" } }] } });
  assert.deepEqual((await look()).map((x) => x.key), ["PAY-40", "PAY-31"]);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).site, "https://acme.atlassian.net");
  // another conversation, and another Maeve, know it by now
  const roll = path.join(home, "rollout.jsonl");
  put(roll, { type: "event_msg", payload: { type: "user_message", message: "ticket PAY-32 please" } }, { type: "response_item", payload: { type: "function_call", name: "shell", call_id: "c", arguments: "{\"command\":\"jira issue view OPS-5\"}" } });
  const next = new TicketWatch(file, home);
  assert.deepEqual((await next.look([{ id: "c", codex: roll }])).c.map((t) => t.url), ["https://acme.atlassian.net/browse/OPS-5", "https://acme.atlassian.net/browse/PAY-32"]);
  // from the screen, for agents without a log here
  const screen = "> do the jira ticket OPS-6\n\n✦ On it. Like OPS-1 before.";
  assert.deepEqual((await next.look([{ id: "s", agent: "gemini", screen }])).s.map((t) => t.key), ["OPS-6"]);
  assert.deepEqual((await next.look([{ id: "s", agent: "gemini", screen: "$ ls" }])).s, []);
  // jira-cli's settings
  fs.mkdirSync(path.join(home, ".config", ".jira"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", ".jira", ".config.yml"), "installation: Cloud\nserver: https://cli.atlassian.net\n");
  assert.equal(usualSite(home, {}), "https://cli.atlassian.net");
  assert.equal(usualSite(home, { JIRA_URL: "env.atlassian.net" }), "https://env.atlassian.net");
  fs.rmSync(home, { recursive: true });
});

test("two windows' looks leave each other's logs alone", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-tickets-"));
  const log = (n) => { const f = path.join(home, `${n}.jsonl`); fs.writeFileSync(f, "{}\n"); return f; };
  const watch = new TicketWatch(null, home);
  const [a, b] = [log("a"), log("b")];
  await watch.look([{ id: "a", codex: a }], null, 1);
  const had = watch.logs.get(`codex:${a}`);
  await watch.look([{ id: "b", codex: b }], null, 2);
  await watch.look([{ id: "a", codex: a }], null, 1);
  assert.equal(watch.logs.get(`codex:${a}`), had);
  watch.forget(1);
  assert.deepEqual([...watch.logs.keys()], [`codex:${b}`]);
  await watch.look([], null, 2);
  assert.equal(watch.logs.size, 0);
  fs.rmSync(home, { recursive: true });
});
