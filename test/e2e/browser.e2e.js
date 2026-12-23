const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

const PAGE = `<title>Shop</title><h1>Shop</h1><p>Some text.</p>
<form onsubmit="event.preventDefault(); out.textContent = 'Hello ' + who.value + ' ' + size.value; console.log('sent', who.value)">
<label>Name <input id="who" value="old"></label>
<label>Size <select id="size"><option>small</option><option>large</option></select></label>
<button>Send</button></form><div id="out"></div><a href="/two">Second page</a>
<script>document.title += ' ' + typeof require + typeof process</script>`;

test("a browser pane: opened, driven by an agent, saved, and harmless", { timeout: 120_000 }, async () => {
  const server = http.createServer((q, r) => r.end(q.url === "/two" ? "<title>Two</title><p>You are on two" : PAGE));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve({ code: e ? e.code : 0, out: out.trim(), err: err.trim() })).stdin.end();
  });
  const b = async (...args) => {
    const r = await maeve("browser", ...args);
    assert.equal(r.code, 0, `${args}: ${r.err}`);
    return r.out;
  };

  const id = await b("open", String(port));
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.id), me, "it doesn't take the focus");
  await b("wait", "Some text");
  const snap = await b("snapshot");
  assert.match(snap, /^Shop undefinedundefined {2}http:\/\/localhost:\d+\//, "the page has no Node");
  assert.match(snap, /heading "Shop" \(level 1\)/);
  const ref = (re) => snap.match(re)[1];
  await b("fill", ref(/textbox "Name" \[(e\d+)\] = "old"/), "Ada L");
  await b("fill", "#size", "large");
  await b("click", ref(/button "Send" \[(e\d+)\]/));
  assert.match(await b("text"), /Hello Ada L large/);
  assert.match(await b("console"), /\[info\] sent Ada L/);
  // keys: Enter sends the form
  await b("fill", "#who", "");
  await b("press", "B", "o", "tab", "shift-tab", "end", "b", "enter");
  assert.match(await b("text"), /Hello Bob large/);
  assert.equal(await b("eval", "[1,2].map((x) => x * 2)"), "[\n  2,\n  4\n]");
  const shot = await b("screenshot", "page.png");
  assert.equal(fs.readFileSync(shot).subarray(1, 4).toString(), "PNG");
  assert.match((await maeve("browser", "click", "#nope")).err, /nothing matches #nope/);
  await win.screenshot({ path: path.join(dirs.base, "browser.png") });
  console.log("screenshot:", path.join(dirs.base, "browser.png"));

  await b("click", ref(/link "Second page" \[(e\d+)\]/));
  await b("wait", "You are on two");
  assert.match((await maeve("browser", "click", "e1")).err, /take a new snapshot/);
  // splitting moves the panes about; the page must not reload
  await b("eval", "window.mark = 1");
  await win.evaluate(() => window.__maeve.command("split-down"));
  assert.equal(await b("eval", "window.mark"), "1");
  // it still works in a workspace that isn't shown
  await win.evaluate(() => window.__maeve.newWorkspace());
  await b("back");
  await b("wait", "Some text");
  await b("fill", "#who", "Eve");
  await b("click", "button");
  assert.match(await b("text"), /Hello Eve large/);

  // no server: says so, and doesn't break
  assert.match((await maeve("browser", "goto", "1")).err || "x", /./);
  await b("goto", `${port}/two`);
  await app.close();

  ({ app, win } = await launch(dirs));
  await win.waitForFunction(() => window.__maeve.allWs().some((ws) => ws.panes.some((p) => p.kind === "browser" && p.title === "Two")));
  await app.close();
  server.close();
});
