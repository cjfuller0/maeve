const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

const ready = (w) => w.waitForFunction(() => window.__maeve?.groups && window.__maeve.allWs().length > 0);
const names = (w) => w.evaluate(() => window.__maeve.allWs().map((x) => x.displayName()));

test("a workspace moves to a window of its own, with its programs, and back; both windows are saved", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  let surface = "";
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_STATE_DIR: dirs.state, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: surface } },
      (e, out, err) => resolve(e ? { err: err.trim() } : out.trim())).stdin.end();
  });
  const main = await win.evaluate(() => { window.__maeve.cur.name = "one"; return window.__maeve.cur.focused.id; });
  const id = await win.evaluate(() => window.__maeve.newWorkspace({ name: "two" }).focused.id);
  await waitForText(win, /\$ /);
  await win.evaluate((i) => window.maeve.write(i, "X=kept; echo shell-$$\r"), id);
  const pid = (await waitForText(win, /shell-\d+/)).match(/shell-(\d+)/)[1];

  const opened = app.waitForEvent("window");
  await win.evaluate(() => window.__maeve.command("to-new-window"));
  const second = await opened;
  await ready(second);
  assert.deepEqual(await names(win), ["one"]);
  assert.deepEqual(await names(second), ["two"]);
  await waitForText(second, new RegExp(`shell-${pid}`));
  await second.evaluate((i) => window.maeve.write(i, "echo $X-$$\r"), id);
  await waitForText(second, new RegExp(`kept-${pid}`));

  // the CLI sees both, and finds a pane wherever it is
  const list = await maeve("list");
  assert.ok(list.includes(id.slice(0, 4)) && list.includes(main.slice(0, 4)), list);
  assert.equal((await maeve("send", id, "echo from-cli"))?.err, undefined);
  await waitForText(second, /^from-cli/m);
  assert.match((await maeve("read", "ffffffffffff")).err, /no pane/);
  // only the window it is in hears of a notification
  surface = id;
  await maeve("notify", "psst");
  await second.waitForFunction(() => window.__maeve.cur.note === "psst", null, { timeout: 10_000 });
  assert.notEqual(await win.evaluate(() => window.__maeve.cur.note), "psst");

  // both come back after a restart
  await win.waitForTimeout(700);
  await app.close();
  const saved = JSON.parse(fs.readFileSync(path.join(dirs.state, "session.json"), "utf8"));
  assert.equal(saved.windows.length, 1);
  ({ app, win } = await launch(dirs));
  for (let i = 0; i < 50 && app.windows().length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(app.windows().length, 2);
  await Promise.all(app.windows().map(ready));
  const has = async (pane) => { for (const w of app.windows()) if (await w.evaluate((i) => window.__maeve.panesById.has(i), pane)) return w; return null; };
  const [a, b] = [await has(main), await has(id)];
  assert.ok(a && b && a !== b);
  assert.equal(await b.evaluate(() => window.__maeve.allWs().length), 1, "the running terminal isn't recovered twice");
  await waitForText(b, new RegExp(`kept-${pid}`));

  // closing the first window leaves its work to the other
  await a.evaluate(() => window.maeve.closeWindow());
  await b.waitForFunction(() => window.__maeve.allWs().length === 2);
  await b.evaluate((i) => { const p = window.__maeve.panesById.get(i); window.__maeve.focusPane(p); window.maeve.write(i, "echo still-here\r"); }, main);
  await waitForText(b, /^still-here/m);
  assert.equal(app.windows().length, 1);

  // and a new one starts with a terminal, whose exit closes just that window
  const third = app.waitForEvent("window");
  await b.evaluate(() => window.__maeve.command("new-window"));
  const c = await third;
  await ready(c);
  await waitForText(c, /\$ /);
  const gone = c.waitForEvent("close");
  await c.evaluate(() => window.maeve.write(window.__maeve.cur.focused.id, "exit\r"));
  await gone;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await b.evaluate(() => window.__maeve.allWs().length), 2);
  await app.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dirs.state, "session.json"), "utf8")).windows, undefined);
});
