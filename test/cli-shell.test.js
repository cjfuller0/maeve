const test = require("node:test");
const assert = require("node:assert/strict");
const { claudeMessages, parse } = require("../src/cli/maeve");
const { spawnSpec } = require("../src/main/shell");

test("hook events map to sidebar messages", () => {
  const m = (ev) => claudeMessages({ session_id: "806d21c3-7f14-48fa", ...ev }, "aaaaaaaaaaaa");
  assert.equal(m({ hook_event_name: "PreToolUse" })[0].value, "Running");
  assert.equal(m({ hook_event_name: "Stop" })[0].value, "Ready");
  assert.equal(m({ hook_event_name: "SessionStart" })[0].value, "Ready");
  const stop = m({ hook_event_name: "Stop" });
  assert.deepEqual(stop.map((x) => x.cmd), ["set-status", "notify", "claude-session"]);
  const end = m({ hook_event_name: "SessionEnd", reason: "other" });
  assert.equal(end[1].ended, true);
  assert.equal(end[1].reason, "other");
  const idle = m({ hook_event_name: "Notification", notification_type: "idle_prompt", message: "x" });
  assert.equal(idle.some((x) => x.cmd === "notify"), false);
  assert.deepEqual(m({ hook_event_name: "Whatever" }), []);
});

test("parse handles flags, = form and --", () => {
  assert.deepEqual(parse(["--title", "T", "hello", "world"], ["title"]), { _: ["hello", "world"], title: "T" });
  assert.deepEqual(parse(["--level=error", "--", "--not-a-flag"], ["level"]), { _: ["--not-a-flag"], level: "error" });
  assert.throws(() => parse(["--nope"], []));
});

test("shell spawn: zsh via ZDOTDIR, bash via --rcfile, bin dir first on PATH", () => {
  const env = { PATH: "/usr/bin:/bin", HOME: "/h" };
  const z = spawnSpec("/bin/zsh", { integrationDir: "/r/shell", binDir: "/r/bin", login: true, env });
  assert.deepEqual(z.args, ["-l"]);
  assert.equal(z.env.ZDOTDIR, "/r/shell/zsh");
  assert.equal(z.env.PATH.split(":")[0], "/r/bin");
  const zu = spawnSpec("/bin/zsh", { integrationDir: "/r/shell", binDir: "/r/bin", login: false, env: { ...env, ZDOTDIR: "/h/.config/zsh" } });
  assert.equal(zu.env.MAEVE_USER_ZDOTDIR, "/h/.config/zsh");
  const b = spawnSpec("/usr/bin/bash", { integrationDir: "/r/shell", binDir: "/r/bin", login: false, env });
  assert.deepEqual(b.args, ["--rcfile", "/r/shell/bashrc", "-i"]);
  assert.equal(b.env.MAEVE_LOGIN, undefined);
});
