const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("panes are arranged, moved and zoomed; tmux's commands; attach from another terminal", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, TMUX_PANE: "", MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve(e ? { code: e.code, err: err.trim() } : out.trim())).stdin.end();
  });
  const tmux = (...args) => maeve("tmux", ...args);
  const tree = () => win.evaluate(() => {
    const names = window.names ||= new Map();
    const t = (n) => (n.split ? [n.split, t(n.a), t(n.b)] : (names.has(n.pane.id) || names.set(n.pane.id, String.fromCharCode(97 + names.size)), names.get(n.pane.id)));
    return window.__maeve.cur.tabs.map((x) => t(x.root));
  });

  // the calls an agent team makes
  assert.equal(await tmux("-V"), "tmux 3.4");
  const first = await tmux("display-message", "-p", "#{pane_id}");
  assert.match(first, /^%\d+$/);
  const b = await tmux("split-window", "-t", first, "-h", "-l", "70%", "-d", "-P", "-F", "#{pane_id}");
  const c = await tmux("split-window", "-dvPF", "#{pane_id}", "-t", b);
  assert.deepEqual(await tree(), [["h", "a", ["v", "b", "c"]]]);
  assert.ok(Math.abs(await win.evaluate(() => window.__maeve.cur.root.ratio) - 0.3) < 0.01);
  assert.equal(await tmux("list-panes", "-t", await tmux("display-message", "-p", "#{session_name}:#{window_index}"), "-F", "#{pane_id}"), [first, b, c].join("\n"));
  await tmux("select-pane", "-t", b, "-T", "researcher");
  await tmux("set-option", "-p", "-t", b, "pane-border-style", "fg=blue");
  await tmux("select-layout", "-t", first, "main-vertical");
  await tmux("send-keys", "-t", c, "echo a;", "Space", "-l", "Enter");
  await tmux("send-keys", "-t", c, "C-u");
  await tmux("send-keys", "-t", c, "echo to''ld", "Enter");
  await win.waitForFunction(() => /^told$/m.test(window.__maeve.cur.panes[2].text()));
  assert.match(await tmux("capture-pane", "-p", "-t", c), /^told$/m);
  assert.match((await tmux("has-session", "-t", "other")).err, /can't find session/);
  await tmux("kill-pane", "-t", c);
  await win.waitForFunction(() => window.__maeve.cur.panes.length === 2);

  // moving and arranging keeps what runs
  await win.evaluate((i) => window.maeve.write(i, "x=still\r"), me);
  const d = await maeve("split", "down");
  const id = { a: me, b: await win.evaluate(() => window.__maeve.cur.panes[1].id), d };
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
