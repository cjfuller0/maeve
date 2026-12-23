const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("files and editor, saved layouts, reopening, broadcast, pane numbers, events", { timeout: 150_000 }, async () => {
  const dirs = tempDirs();
  fs.mkdirSync(path.join(dirs.work, "src"));
  fs.writeFileSync(path.join(dirs.work, "src", "app.js"), "const a = 1;\nconst needle = 2;\n");
  fs.writeFileSync(path.join(dirs.work, "notes.md"), "# Notes\n");
  const { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const cli = path.join(__dirname, "..", "..", "src", "cli", "maeve.js");
  const env = { ...process.env, MAEVE_STATE_DIR: dirs.state, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me };
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd: dirs.work, env }, (e, out, err) => resolve(e ? { code: e.code, err: err.trim() } : out.trim())).stdin.end();
  });
  const events = spawn(process.execPath, [cli, "events"], { env });
  let heard = "";
  events.stdout.on("data", (d) => (heard += d));

  // the editor
  await maeve("open", "src/app.js:2");
  await win.waitForSelector(".cm-content >> text=needle");
  await win.waitForFunction(() => document.activeElement.classList.contains("cm-content"));
  await win.keyboard.type("// here ");
  await win.waitForSelector(".files .dlg-ok:not([hidden])");
  await win.keyboard.press("ControlOrMeta+s");
  await win.waitForFunction(() => !window.__maeve.cur.panes[1].dirty);
  assert.equal(fs.readFileSync(path.join(dirs.work, "src", "app.js"), "utf8"), "const a = 1;\n// here const needle = 2;\n");
  // an agent changes it: it follows; or, with unsaved changes here, asks
  fs.writeFileSync(path.join(dirs.work, "src", "app.js"), "changed elsewhere\n");
  await win.waitForSelector(".cm-content >> text=changed elsewhere", { timeout: 8000 });
  await win.keyboard.type("mine ");
  fs.writeFileSync(path.join(dirs.work, "src", "app.js"), "changed again\n");
  await win.keyboard.press("ControlOrMeta+s");
  await win.waitForSelector(".dlg >> text=Save over app.js?");
  await win.click(".dlg-back .dlg-ok");
  await win.waitForFunction(() => !window.__maeve.cur.panes[1].dirty);
  assert.match(fs.readFileSync(path.join(dirs.work, "src", "app.js"), "utf8"), /mine/);
  // the tree, and search
  await win.click(".fl-row >> text=src");
  await win.waitForSelector(".fl-row.on >> text=app.js");
  await win.fill(".fl-find", "Notes");
  await win.waitForSelector(".fl-hit >> text=notes.md");
  await win.click(".fl-line");
  await win.waitForSelector(".cm-content >> text=# Notes");
  await win.screenshot({ path: path.join(dirs.base, "files.png") });
  // a file named in a terminal is a link
  await win.evaluate((id) => window.maeve.write(id, "clear; echo see src/app.js:2 and no/such.txt\r"), me);
  await win.waitForFunction((id) => /^see src/m.test(window.__maeve.panesById.get(id).text()), me);
  const links = await win.evaluate((id) => {
    const p = window.__maeve.panesById.get(id);
    const y = p.text().split("\n").findIndex((l) => l.startsWith("see src"));
    return new Promise((r) => p.term._core._linkProviderService.linkProviders.at(-1).provideLinks(y + 1, (l) => r((l || []).map((x) => x.text))));
  }, me);
  assert.deepEqual(links, ["src/app.js:2"]);

  // broadcast, numbers
  await maeve("split", "down");
  await win.waitForFunction(() => window.__maeve.cur.panes.length === 3);
  await win.evaluate((id) => window.__maeve.panesById.get(id).focus(), me);
  await win.evaluate(() => window.__maeve.command("broadcast"));
  await win.waitForTimeout(600);
  await win.keyboard.type("echo to-all\n");
  await win.waitForFunction(() => window.__maeve.cur.panes.filter((p) => p.term && /^to-all$/m.test(p.text())).length === 2);
  await win.evaluate(() => { window.__maeve.command("broadcast"); window.__maeve.command("pane-numbers"); });
  await win.waitForSelector(".pane-no");
  await win.keyboard.press("2");
  await win.waitForFunction((id) => !document.querySelector(".pane-no") && window.__maeve.cur.focused.id !== id, me);

  // a layout, for another folder
  await win.evaluate((id) => window.maeve.write(id, "sleep 77\r"), me);
  await win.waitForFunction((id) => window.__maeve.panesById.get(id).fg === "sleep 77", me);
  await win.evaluate((id) => window.__maeve.panesById.get(id).focus(), me);
  const file = await maeve("layout", "save", "mine");
  assert.match(fs.readFileSync(file, "utf8"), /"run": "sleep 77"/);
  assert.match(await maeve("layout", "list"), /^mine +yours$/);
  const other = path.join(dirs.base, "other");
  fs.mkdirSync(other);
  await maeve("layout", "open", "mine", "--cwd", other);
  await win.waitForFunction((d) => { const w = window.__maeve.cur; return w.name === "mine" && w.panes.length === 3 && w.panes.some((p) => p.fg === "sleep 77" && p.cwd() === d); }, other, { timeout: 15_000 });
  assert.match((await maeve("layout", "open", "nope")).err, /no layout is called/);

  // closed, and back
  await win.evaluate(() => { const w = window.__maeve.cur; window.gone = w.panes.length; w.panes.find((p) => p.kind === "files").hangup(); });
  await win.waitForFunction(() => window.__maeve.cur.panes.length === window.gone - 1);
  await win.evaluate(() => window.__maeve.command("reopen-closed"));
  await win.waitForFunction(() => window.__maeve.cur.focused?.kind === "files" && window.__maeve.cur.tabs.length === 2);
  // a workspace comes back whole, and an archived one isn't among the closed
  const shape = () => win.evaluate(() => { const w = window.__maeve.cur; return JSON.stringify([w.name, w.tabs.length, w.panes.map((p) => p.kind || "terminal")]); });
  const was = await shape();
  await win.evaluate(() => window.__maeve.cur.close());
  await win.waitForFunction(() => window.__maeve.cur.name !== "mine");
  await win.evaluate(() => window.__maeve.command("reopen-closed"));
  await win.waitForFunction(() => window.__maeve.cur.name === "mine");
  assert.equal(await shape(), was);
  const before = await win.evaluate(() => { const a = window.__maeve; a.newWorkspace({ name: "put away" }); return a.closed.length; });
  await win.evaluate(() => window.__maeve.archive(window.__maeve.cur));
  await win.waitForFunction(() => window.__maeve.allWs().every((w) => w.name !== "put away"));
  assert.equal(await win.evaluate(() => window.__maeve.closed.length), before);

  await maeve("notify", "ping");
  await win.waitForTimeout(500);
  const seen = heard.trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(seen.some((e) => e.event === "pane-opened" && e.kind === "files"));
  assert.ok(seen.some((e) => e.event === "notification" && e.body === "ping" && e.pane === me));
  events.kill();
  console.log("screenshot:", dirs.base);
  await app.close();
});
