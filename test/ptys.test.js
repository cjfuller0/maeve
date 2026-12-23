const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Ptys } = require("../src/main/ptys");

const until = async (fn, what) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${what}`);
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const dirs = [];
const tempDir = () => {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-ptyd-")));
  return dirs[dirs.length - 1];
};
// a failed test leaves its keeper, which would keep this process waiting
test.afterEach(() => {
  for (const d of dirs) for (const f of fs.readdirSync(d)) {
    try {
      process.kill(parseInt(f, 10), "SIGKILL");
    } catch {
      /* gone */
    }
  }
});

/** A Maeve's worth of terminals, remembering what each one showed. */
async function client(dir, opts = {}) {
  const c = new Ptys({ dir, ...opts });
  c.out = {};
  c.ended = [];
  c.on("data", (id, d, replay) => (c.out[id] = (replay ? "<replay>" : c.out[id] || "") + d));
  c.on("exit", (id) => c.ended.push(id));
  c.on("started", (id, s) => (c.last = { id, ...s }));
  c.on("failed", (id, m) => (c.failure = m));
  await c.start();
  c.leave = () => { for (const k of c.keepers) k.c.destroy(); };
  c.sh = (id, more = {}) => c.open({ id, file: "/bin/sh", args: [], cwd: "/", env: { PATH: process.env.PATH, PS1: "$ ", TERM: "xterm-256color" }, cols: 80, rows: 24, ...more });
  return c;
}

test("terminals outlive the app, with their screen, and end when told to", async () => {
  const dir = tempDir();
  const a = await client(dir);
  a.sh("aaa");
  a.write("aaa", "X=kept; printf '\\033[31mred-line\\033[0m\\n'; printf '\\033[?2004h'\n"); // before it is even up
  await until(() => /red-line\S*\r\n/.test(a.out.aaa || ""), "output");
  const [[, pid]] = a.pids();
  a.leave();

  // while nobody is looking, it carries on, and a program that asks the terminal something is answered
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(alive(pid));

  const b = await client(dir);
  assert.deepEqual(b.adopted(), [{ id: "aaa", cwd: "/", pid }]);
  b.sh("aaa", { cols: 100, rows: 30, run: "echo not-again" });
  await until(() => b.out.aaa, "the screen");
  assert.equal(b.last.resumed, true);
  assert.match(b.out.aaa, /^<replay>/, "in place of what is shown, not after it");
  assert.match(b.out.aaa, /\x1b\[31mred-line/);
  assert.match(b.out.aaa, /\x1b\[\?2004h/, "modes come back too");
  assert.deepEqual(b.adopted(), []);
  b.write("aaa", "echo $X; stty size\n");
  await until(() => /kept\r\n30 100/.test(b.out.aaa), "the same shell, resized");
  assert.doesNotMatch(b.out.aaa, /not-again/);

  b.sh("bbb");
  await until(() => b.pids().length === 2, "a second one");
  b.write("bbb", "echo mask:$(umask)\n");
  await until(() => /mask:\d/.test(b.out.bbb), "umask");
  assert.equal(parseInt(b.out.bbb.match(/mask:(\d+)/)[1], 8), process.umask(), "the user's own");
  assert.equal(fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).mode & 0o077, 0, "but the socket is private");
  assert.equal(b.keepers.size, 1);
  b.hangup("aaa");
  await until(() => b.ended.includes("aaa"), "hangup");
  const { pid: keeper } = [...b.keepers][0];
  b.stopAll();
  await until(() => !alive(keeper), "the keeper leaves");
  assert.deepEqual(b.ended, ["aaa", "bbb"]);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("a question asked while the app is away gets an answer", async () => {
  const dir = tempDir();
  const a = await client(dir);
  a.sh("aaa");
  a.write("aaa", "sleep 0.5; stty -echo -icanon min 1; printf '\\033[6n'; R=$(dd bs=1 count=4 2>/dev/null | od -c | head -1); stty sane; echo \"got:$R\"\n");
  await until(() => a.pids().length, "start");
  a.leave();
  await new Promise((r) => setTimeout(r, 900));
  const b = await client(dir);
  b.sh("aaa");
  await until(() => /got:0000000 +033 +\[/.test(b.out.aaa || ""), "the answer");
  b.stopAll();
  await until(() => !fs.readdirSync(dir).length, "gone");
});

test("after an update new terminals get a new keeper, and the old one stays while needed", async () => {
  const dir = tempDir();
  const script = path.join(__dirname, "..", "src", "daemon", `ptyd-test-${process.pid}.js`);
  const real = path.join(__dirname, "..", "src", "daemon", "ptyd.js");
  fs.copyFileSync(real, script);
  try {
    const a = await client(dir, { script });
    a.sh("old");
    await until(() => a.pids().length, "start");
    a.leave();
    fs.rmSync(script);
    fs.copyFileSync(real, script);
    fs.appendFileSync(script, "// newer\n");
    const b = await client(dir, { script });
    b.sh("old");
    b.sh("new");
    await until(() => b.pids().length === 2 && b.out.old && b.out.new, "both");
    assert.equal(b.keepers.size, 2);
    b.stopAll();
    await until(() => !fs.readdirSync(dir).length, "gone");
  } finally {
    fs.rmSync(script, { force: true });
  }
});

test("a dead keeper's socket is cleared, and a program that can't start says why", async () => {
  const dir = tempDir();
  const a = await client(dir);
  a.sh("aaa");
  await until(() => a.pids().length, "start");
  process.kill([...a.keepers][0].pid, "SIGKILL");
  await until(() => a.ended.includes("aaa"), "the app is told");
  assert.equal(fs.readdirSync(dir).length, 1);
  const b = await client(dir);
  assert.equal(fs.readdirSync(dir).length, 0);
  b.sh("bbb");
  await until(() => b.pids().length, "a fresh keeper");
  b.stopAll();
  const c = new Ptys({ dir, execPath: "/nonexistent" });
  let why = null;
  c.on("failed", (_id, m) => (why = m));
  c.open({ id: "x", cols: 80, rows: 24 });
  await until(() => why, "failure");
  assert.match(why, /didn't start.*(ENOENT|exited with 12[67])/);
});

test("maeve attach ends when there is nothing to attach to", async () => {
  const base = tempDir();
  const dir = path.join(base, "terminals");
  const a = await client(dir);
  a.sh("aaa");
  await until(() => a.pids().length, "start");
  const r = await new Promise((resolve) => {
    require("child_process").execFile(process.execPath, [path.join(__dirname, "..", "src", "cli", "maeve.js"), "attach", "zzz"],
      { env: { PATH: process.env.PATH, HOME: base, MAEVE_SOCKET: path.join(base, "none.sock") }, timeout: 8000 }, (e, out, err) => resolve({ killed: e?.killed, err }));
  });
  a.stopAll();
  await until(() => !fs.readdirSync(dir).length, "gone");
  assert.match(r.err, /no terminal "zzz"/);
  assert.equal(r.killed, false);
});
