const test = require("node:test");
const assert = require("node:assert/strict");
const p = require("../src/main/procinfo");

const PS = `
  100     1   100   200 /bin/zsh -l
  200   100   200   200 /opt/claude-code/bin/claude --settings {"hooks":1} --resume abc
  300   100   300   100 node /usr/lib/node_modules/@openai/codex/bin/codex.js
  400     1   400    -1 claude bg-pty-host --bg-pty-host /tmp/x.sock 80 24 -- /opt/claude-code/bin/claude --session-id x
  500   100   500   500 /Users/me/.local/bin/cursor-agent
  600   100   200   200 python3 -m http.server 8000
`;

test("parsePs builds the process tree", () => {
  const t = p.parsePs(PS);
  assert.equal(t.procs.size, 6);
  assert.deepEqual(p.descendants(100, t).sort(), [100, 200, 300, 500, 600]);
});

test("foreground: the tty's foreground group, or null at the prompt", () => {
  const t = p.parsePs(PS);
  assert.equal(p.foreground(100, t)?.split(" ")[0], "claude");
  const idle = p.parsePs("  100 1 100 100 -zsh\n");
  assert.equal(p.foreground(100, idle), null);
});

test("vendorOf recognises agents, unwrapping script runners", () => {
  const v = (args) => p.vendorOf(args);
  assert.equal(v("/opt/claude-code/bin/claude --resume x"), "claude");
  assert.equal(v("node /usr/lib/node_modules/@openai/codex/bin/codex.js"), "codex");
  assert.equal(v("/usr/local/bin/codex"), "codex");
  assert.equal(v("/Users/me/.local/bin/cursor-agent"), "cursor");
  assert.equal(v("node /x/bin/gemini.js"), "gemini");
  assert.equal(v("copilot"), "copilot");
  assert.equal(v("claude bg-pty-host --bg-pty-host /tmp/x.sock"), null); // daemon worker, not in a pane
  assert.equal(v("vim notes.md"), null);
});

test("commandLabel shortens and unwraps", () => {
  assert.equal(p.commandLabel("python3 -m http.server 8000"), "python3 -m http.server 8000");
  assert.equal(p.commandLabel("node /x/y/server.js --port 3000"), "server.js --port 3000");
  assert.equal(p.commandLabel("-zsh"), "zsh");
  assert.ok(p.commandLabel("x ".repeat(40)).length <= 40);
});

test("agentPids: an agent that another agent started isn't the terminal's", () => {
  const vendors = (ps, pid = 100) => { const t = p.parsePs(ps); return p.agentPids(pid, t).map((x) => p.vendorOf(t.procs.get(x).args)); };
  assert.deepEqual(vendors(`
  100     1   100   200 /bin/bash -i
  200   100   200   200 /opt/claude-code/bin/claude
  300   200   300    -1 /bin/bash -c node scripts/demo.js
  400   300   300    -1 /bin/bash /tmp/demo/bin/codex
`), ["claude"], "Claude tests something that runs codex");
  assert.deepEqual(vendors(`
  100     1   100   200 -zsh
  200   100   200   200 node /usr/lib/node_modules/@openai/codex/bin/codex.js
  300   200   200   200 /usr/lib/node_modules/@openai/codex/vendor/codex
  400   300   400    -1 claude -p review this
`), ["codex", "codex"], "a launcher and its program are one agent");
  assert.deepEqual(vendors(PS).sort(), ["claude", "codex", "cursor"], "side by side, each counts");
});
