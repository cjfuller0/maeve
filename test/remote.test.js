// The app's side of a server and the keeper there, with a stand-in for ssh that stays here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Remotes } = require("../src/main/remote");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await sleep(25);
  }
  throw new Error(`timed out: ${what}`);
};
const python = require("child_process").spawnSync("python3", ["-V"]).status === 0;

function server(script = 'for a; do last=$a; done; exec sh -c "$last"') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-remote-"));
  const ssh = path.join(dir, "ssh");
  fs.writeFileSync(ssh, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  const r = new Remotes(() => ({ ssh, env: { MAEVE_REMOTE_DIR: path.join(dir, "there"), HOME: dir } }));
  r.out = {};
  r.ended = [];
  r.on("data", (id, d) => (r.out[id] = (r.out[id] || "") + d));
  r.on("exit", (id) => r.ended.push(id));
  r.tidy = () => {
    r.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); // the keeper may still write there
  };
  return r;
}
async function connected(r) {
  const h = r.host("box");
  h.connect();
  await until(() => h.up, "the connection");
  return h;
}
const pane = (id, more) => ({ id, cwd: "/", cols: 80, rows: 24, ...more });

test("a conversation comes back on a server that is connected already", { skip: !python }, async () => {
  const r = server();
  try {
    const h = await connected(r);
    const told = [];
    h.tell = (m) => told.push(m); // and not to the server, which would start it
    r.open("box", pane("aaa", { claude: "12345678-1234-1234-1234-123456789abc" }));
    r.open("box", pane("bbb", { run: "echo plain" }));
    assert.deepEqual(told.filter((m) => m.op === "spawn").map((m) => m.run), ["claude --resume 12345678-1234-1234-1234-123456789abc", "echo plain"]);
  } finally {
    r.tidy();
  }
});

test("a bad command or message leaves the server's other terminals alone", { skip: !python }, async () => {
  const r = server();
  try {
    const h = await connected(r);
    r.open("box", pane("aaa"));
    r.open("box", pane("bbb", { run: "echo \ud800" }));
    r.open("box", pane("ccc", { run: ["x"] }));
    h.tell({ op: "exec", argv: ["true"] }); // without a number to answer to
    await sleep(900);
    r.write("aaa", "echo still-$((40 + 2))\r");
    await until(() => /still-42/.test(r.out.aaa || ""), "the first one");
    assert.deepEqual(r.ended, []);
    r.stopAll();
    await until(() => r.ended.length === 3, "the end");
  } finally {
    r.tidy();
  }
});

test("a terminal that ended while a dead connection still hung there has ended", { skip: !python }, async () => {
  const r = server();
  try {
    const h = await connected(r);
    r.open("box", pane("aaa", { cwd: "/" }));
    r.open("box", pane("bbb"));
    await until(() => r.out.aaa && r.out.bbb, "both");
    // the old connection stays, but nobody listens on this side
    const old = h.child;
    old.stdout.removeAllListeners("data");
    old.stdout.resume();
    r.write("aaa", "exit\r");
    await sleep(700);
    h.child = null;
    h.set("waiting");
    h.connect();
    await until(() => h.up, "again");
    await until(() => r.ended.includes("aaa"), "it is known to have ended");
    assert.doesNotMatch(r.out.aaa, /new shell/);
    await sleep(200);
    old.kill();
    r.stopAll();
    await until(() => r.ended.length === 2, "the end");
  } finally {
    r.tidy();
  }
});

test("a line without an end from a server is cut off", async () => {
  const r = server("exec head -c 90000000 /dev/zero");
  try {
    const h = r.host("box");
    h.connect();
    await until(() => h.state.state === "waiting", "the cut");
    assert.match(h.state.error, /more than Maeve can take/);
  } finally {
    r.tidy();
  }
});
