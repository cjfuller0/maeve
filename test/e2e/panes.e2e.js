const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("panes are arranged, moved and zoomed; attach from another terminal", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve(e ? { code: e.code, err: err.trim() } : out.trim())).stdin.end();
  });
  const tree = () => win.evaluate(() => {
    const names = window.names ||= new Map();
    const t = (n) => (n.split ? [n.split, t(n.a), t(n.b)] : (names.has(n.pane.id) || names.set(n.pane.id, String.fromCharCode(97 + names.size)), names.get(n.pane.id)));
    return window.__maeve.cur.tabs.map((x) => t(x.root));
  });

  const b = await maeve("split", "right");
  assert.deepEqual(await tree(), [["h", "a", "b"]]);

  // moving and arranging keeps what runs
  // (a short prompt: bash draws one that wraps over the line above when its pane is resized)
  await win.evaluate((i) => window.maeve.write(i, "PS1='$ '; x=still\r"), me);
  const d = await maeve("split", "down");
  const id = { a: me, b, d };
  await maeve("swap", id.a, id.b);
  await maeve("move", id.a, "--beside", d, "--down");
  assert.deepEqual((await tree()).length, 1);
  await maeve("move", id.a);
  assert.deepEqual((await tree()).map((t) => (Array.isArray(t) ? t.length : 1)), [3, 1]);
  await maeve("move", id.a, "--beside", d);
  await maeve("layout", "tiled");
  await maeve("layout", "even-horizontal");
  await win.evaluate((i) => window.maeve.write(i, "echo $x-here\r"), id.a);
  await win.waitForFunction((i) => /still-here/.test(window.__maeve.panesById.get(i).text()), id.a);
  const widths = () => win.evaluate(() => window.__maeve.cur.panes.map((p) => p.host.offsetWidth));
  await maeve("zoom", id.a);
  await new Promise((r) => setTimeout(r, 200));
  const w = await win.evaluate((i) => [window.__maeve.panesById.get(i).host.offsetWidth, window.__maeve.cur.el.offsetWidth], id.a);
  assert.ok(w[0] > w[1] - 40, `zoomed: ${w}`);
  await maeve("zoom", id.a);
  // another tab isn't hidden by a pane that fills this one
  await maeve("zoom", id.a);
  const seen = await win.evaluate((i) => {
    const a = window.__maeve; const p = a.panesById.get(i); const { ws } = p; const { tab } = ws;
    const fresh = ws.newTab();
    const how = [getComputedStyle(fresh.el).visibility, ws.zoomed];
    fresh.hangup();
    ws.showTab(tab);
    return how;
  }, id.a);
  assert.deepEqual(seen, ["visible", null]);
  await win.waitForFunction((i) => window.__maeve.panesById.get(i).ws.tabs.length === 1, id.a);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok((await widths()).every((x) => x < w[1] - 40));

  // attach: a terminal in a terminal
  await win.evaluate(([i, cmd]) => window.maeve.write(i, `${cmd}\r`), [id.b, `clear; maeve attach ${id.a.slice(0, 6)}`]);
  await win.waitForFunction((i) => /still-here/.test(window.__maeve.panesById.get(i).text()), id.b);
  await win.waitForSelector(".away-note");
  await win.evaluate((i) => window.maeve.write(i, "echo from-$x-afar\r"), id.b);
  for (const i of [id.a, id.b]) await win.waitForFunction((i) => /from-still-afar/.test(window.__maeve.panesById.get(i).text()), i);
  await win.screenshot({ path: path.join(dirs.base, "attach.png") });
  await win.evaluate((i) => window.maeve.write(i, "\x1d"), id.b);
  await win.waitForFunction((i) => /\[detached\]/.test(window.__maeve.panesById.get(i).text()), id.b);
  await win.waitForFunction(() => !document.querySelector(".away-note"));
  await win.evaluate((i) => window.maeve.write(i, "echo $x-$COLUMNS-$(tput cols)\r"), id.a);
  const cols = await win.evaluate((i) => window.__maeve.panesById.get(i).term.cols, id.a);
  await win.waitForFunction(([i, c]) => new RegExp(`still-\\d+-${c}`).test(window.__maeve.panesById.get(i).text()), [id.a, cols]);
  console.log("screenshot:", dirs.base);
  await app.close();
});
