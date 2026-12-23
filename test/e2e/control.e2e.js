const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("one agent runs another: split, send, read, wait", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  // {code, out, err}
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve({ code: e ? e.code : 0, out: out.trim(), err: err.trim() })).stdin.end();
  });

  const { out: b } = await maeve("split", "down", "echo", "it's up;", "$HOME");
  assert.match(b, /^[0-9a-f]{12}$/);
  assert.deepEqual(await maeve("wait", b, "--for", "it's up; $HOME", "--now"), { code: 0, out: "found", err: "" });
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.id), me, "a script doesn't take the focus");

  // busy, then idle; its output, which wraps on screen, comes back whole
  const long = "x".repeat(300);
  await maeve("send", b, `sleep 3; echo ${long}-end; false`);
  const list = JSON.parse((await maeve("list", "--json")).out);
  assert.deepEqual(list.map((p) => p.pane), [me, b]);
  assert.equal(list[1].state, "working");
  const t0 = Date.now();
  assert.equal((await maeve("wait", b)).out, "idle");
  assert.ok(Date.now() - t0 > 2500);
  assert.match((await maeve("read", b, "--all")).out, new RegExp(`^${long}-end$`, "m"));

  // keys; and an agent that asks something
  await maeve("send", b, "cat");
  await maeve("key", b, "h", "i", "enter", "ctrl-c");
  await maeve("wait", b, "--for", "^C", "--now");
  await maeve("send", b, "exec -a claude sleep 60");
  await win.waitForFunction((id) => window.__maeve.panesById.get(id).procs.includes("claude"), b);
  await win.evaluate((id) => window.__maeve.onMessage({ cmd: "set-status", surface: id, key: "claude", value: "Needs input", color: "orange", owner: "claude" }), b);
  assert.deepEqual(await maeve("wait", b), { code: 3, out: "needs-input", err: "" });
  assert.equal((await maeve("wait", b, "--for", "never", "--timeout", "0.5")).code, 1);

  // in the background, by name; and closing
  const { out: c } = await maeve("new", "--background", "--name", "Helper", "--group", "Bots");
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.id), me);
  assert.match((await maeve("list")).out, new RegExp(`${c}.*Helper`));
  await maeve("send", "helper", "exit");
  assert.equal((await maeve("wait", c, "--closed")).out || "closed", "closed");
  assert.match((await maeve("read", "helper")).err, /no pane "helper"/);
  await maeve("close", b);
  await win.waitForFunction(() => window.__maeve.cur.panes.length === 1);
  await app.close();
});
