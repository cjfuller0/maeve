// The parts that deal with real processes: probes, the socket, the shell and `claude`
// wrappers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { execFile, execFileSync, spawn } = require("child_process");
const p = require("../src/main/procinfo");
const claude = require("../src/main/claude");
const shell = require("../src/main/shell");

const CLI = path.join(__dirname, "..", "src", "cli", "maeve.js");
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-")));
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("MAEVE_")));

test("a child process is found with its folder and listening port", async () => {
  const cwd = temp();
  const child = spawn(process.execPath, ["-e", 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>console.log(s.address().port))'], { cwd });
  try {
    const port = await new Promise((r) => child.stdout.once("data", (d) => r(Number(d))));
    const table = await p.psTable();
    assert.ok(p.descendants(process.pid, table).includes(child.pid));
    assert.equal((await p.cwds([child.pid])).get(child.pid), cwd);
    assert.deepEqual((await p.listeningPorts([child.pid])).get(child.pid), [port]);
  } finally {
    child.kill();
  }
});

/** Runs `maeve ARGS`, and gives back the messages the app would receive. */
async function messages(args, { input = "", env = {} } = {}) {
  const sock = path.join(temp(), "s");
  let got = "";
  const server = net.createServer({ allowHalfOpen: true }, (c) => c.on("data", (d) => (got += d))
    .on("end", () => c.end(got.includes('"reply":true') ? '{"ok":{"pane":"bbbbbbbbbbbb"}}' : "")));
  await new Promise((r) => server.listen(sock, r));
  try {
    await new Promise((resolve, reject) => {
      const c = execFile(process.execPath, [CLI, ...args], { env: { ...clean(), HOME: temp(), MAEVE_SOCKET: sock, MAEVE_SURFACE: "aaaaaaaaaaaa", ...env } },
        (e, _out, err) => (e ? reject(new Error(err)) : resolve()));
      c.stdin.end(input);
    });
  } finally {
    await new Promise((r) => server.close(r));
  }
  return got.trim() ? got.trim().split("\n").map((l) => JSON.parse(l)) : [];
}

test("the maeve command sends what was asked", async () => {
  const surface = "aaaaaaaaaaaa";
  assert.deepEqual(await messages(["notify", "--title", "T", "all", "done"]), [{ cmd: "notify", surface, title: "T", body: "all done" }]);
  assert.deepEqual(await messages(["set-progress", "0.5", "--label=half"]), [{ cmd: "set-progress", surface, value: 0.5, label: "half" }]);
  assert.deepEqual(await messages(["theme", "set", "nord"]), [{ cmd: "theme", action: "set", name: "Nord" }]);
  const [n] = await messages(["new", "--name", "x", "--cwd", "/tmp", "echo", "two words", "it's"]);
  assert.equal(n.run, `echo 'two words' 'it'\\''s'`);
  assert.deepEqual([n.name, n.cwd, n.from], ["x", "/tmp", surface]);
  const [status] = await messages(["claude-hook"], { input: '{"hook_event_name":"Stop"}' });
  assert.equal(status.value, "Ready");
  const said = "## Done\n\nI fixed **`a.js`**; see [the PR](http://x).\n```js\ncode\n```\n- all tests pass";
  const done = await messages(["claude-hook"], { input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: said }) });
  assert.equal(done[1].body, "Done I fixed a.js; see the PR. all tests pass");
  assert.deepEqual(await messages(["claude-hook"], { input: "not json" }), []);
});

test("a Claude hook is quick: Claude Code waits for it around every tool call", async () => {
  const start = Date.now();
  await messages(["claude-hook"], { input: '{"hook_event_name":"PreToolUse"}' });
  assert.ok(Date.now() - start < 2500, `took ${Date.now() - start} ms`);
});

test("the maeve command explains its mistakes", async () => {
  await assert.rejects(messages(["log", "x"]), /usage:/);
  await assert.rejects(messages(["set-status", "only-key"]), /usage: maeve set-status/);
  await assert.rejects(messages(["notify", "x"], { env: { MAEVE_SURFACE: "" } }), /not running inside a Maeve terminal/);
  await assert.rejects(messages(["notify", "x"], { env: { MAEVE_SOCKET: "/nowhere/s" } }), /Maeve is not running/);
});

test("the installed launcher passes on every command the CLI has", () => {
  const cli = fs.readFileSync(CLI, "utf8");
  const main = cli.slice(cli.indexOf("async function main("));
  const commands = [...main.matchAll(/^ {4}case "([a-z-]+)":/gm)].map((m) => m[1]);
  const launcher = fs.readFileSync(path.join(__dirname, "..", "install.sh"), "utf8").match(/^ {2}(notify\|[a-z|-]+)\)/m)[1].split("|");
  assert.ok(commands.length > 10);
  assert.deepEqual([...commands, "claude-hook", "claude-statusline", "opencode-hook"].filter((c) => !/^(--?)?h(elp)?$/.test(c) && !launcher.includes(c)), []); // it has a help of its own
});

test("bash starts with the user's own files, then Maeve's commands first on PATH", () => {
  const home = temp();
  const dir = path.join(home, "integration");
  shell.install(dir);
  fs.writeFileSync(path.join(home, ".bashrc"), "export FROM_RC=yes\nPATH=/early:$PATH\n");
  const spec = shell.spawnSpec("/bin/bash", { integrationDir: dir, binDir: "/maeve-bin", login: false, env: { HOME: home, PATH: "/usr/bin:/bin" } });
  const out = execFileSync(spec.file, [...spec.args, "-c", 'echo "$FROM_RC $PATH"'], { env: spec.env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.match(out.trim().split("\n").pop(), /^yes \/maeve-bin:\/early:/);
});

test("the claude wrapper adds hooks for its pane, but not to subcommands or elsewhere", () => {
  const d = temp();
  const bin = path.join(d, "bin");
  const real = path.join(d, "real");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "claude"), '#!/bin/sh\nfor a in "$@"; do echo "[$a]"; done\n', { mode: 0o755 });
  const { settings } = claude.install(bin, { execPath: "/x/it's", cliPath: "/cli.js", sock: "/s", runAsNode: true });
  const run = (args, env) => execFileSync(path.join(bin, "claude"), args,
    { encoding: "utf8", env: { PATH: `${bin}:${real}:/usr/bin:/bin`, MAEVE_CLAUDE_SETTINGS: settings, ...env } }).trim();
  const out = run(["hello world"], { MAEVE_SURFACE: "aaaaaaaaaaaa" }).split("\n");
  assert.equal(out[0], "[--settings]");
  assert.match(JSON.parse(out[1].slice(1, -1)).hooks.Stop[0].hooks[0].command, /claude-hook --surface aaaaaaaaaaaa --socket '\/s'$/);
  assert.equal(out[2], "[hello world]");
  assert.equal(run(["attach", "x"], { MAEVE_SURFACE: "aaaaaaaaaaaa" }), "[attach]\n[x]");
  assert.equal(run(["hi"], {}), "[hi]");
  assert.equal(run(["hi"], { MAEVE_SURFACE: "aaaaaaaaaaaa", MAEVE_CLAUDE_HOOKS: "0" }), "[hi]");
});
