// The tree-style sidebar (child workspaces), and panes getting their space back when a
// split closes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { launch, tempDirs, type } = require("./harness");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(150);
  }
  throw new Error(`condition not met (last: ${JSON.stringify(last)})`);
}

/** The sidebar as [depth, name] rows, as drawn. */
const tree = (win) => win.evaluate(() => [...document.querySelectorAll(".ws-row")].map((r) => [
  +r.style.getPropertyValue("--depth"), r.querySelector(".ws-title").textContent,
]));

test("closing a split gives the other pane the whole workspace back", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 760));
  await sleep(800);
  const width = () => win.evaluate(() => {
    const ws = window.__maeve.cur;
    return { pane: ws.panes[0].el.getBoundingClientRect().width, ws: ws.el.getBoundingClientRect().width };
  });
  const before = await width();
  for (const dir of ["h", "v"]) {
    await win.evaluate((d) => window.__maeve.cur.split(d), dir);
    await until(() => win.evaluate(() => window.__maeve.cur.panes.length === 2));
    await sleep(600);
    await win.evaluate(() => window.__maeve.cur.panes[1].hangup());
    await until(() => win.evaluate(() => window.__maeve.cur.panes.length === 1));
    await sleep(400);
    const after = await width();
    assert.ok(Math.abs(after.pane - before.pane) <= 2, `after a ${dir} split closed the pane is ${after.pane}px, was ${before.pane}px`);
    const h = await win.evaluate(() => {
      const ws = window.__maeve.cur;
      return [ws.panes[0].el.getBoundingClientRect().height, ws.el.getBoundingClientRect().height];
    });
    assert.ok(h[1] - h[0] <= 10, `after a ${dir} split closed the pane is ${h[0]}px tall in ${h[1]}px`);
  }
  await app.close();
});

test("child workspaces: opened from a workspace, folded, moved, and saved", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await sleep(800);
  const A = (fn, arg) => win.evaluate(fn, arg);

  await A(() => { window.__maeve.cur.name = "parent"; });
  // `maeve new` from inside a workspace opens a child of it
  await type(win, "maeve new --name kid1\r");
  await until(() => A(() => window.__maeve.allWs().length === 2));
  await A(() => { const a = window.__maeve; a.select(a.allWs()[0]); });
  await sleep(300);
  await type(win, "maeve new --name kid2\r");
  await until(() => A(() => window.__maeve.allWs().length === 3));
  // a grandchild, and a sibling at the top level
  await A(() => { const a = window.__maeve; a.newWorkspace({ parent: a.allWs()[1], name: "grandkid" }); });
  await A(() => { const a = window.__maeve; a.select(a.allWs()[0]); a.newWorkspace({ name: "other" }); });
  await until(() => A(() => window.__maeve.allWs().length === 5));
  await A(() => window.__maeve.refresh(true));
  assert.deepEqual(await tree(win), [[0, "parent"], [1, "kid1"], [2, "grandkid"], [1, "kid2"], [0, "other"]]);

  // fold the parent: its subtree hides behind a +3
  await A(() => { const a = window.__maeve; a.toggleSubtree(a.allWs()[0]); a.refresh(true); });
  assert.deepEqual(await tree(win), [[0, "parent"], [0, "other"]]);
  assert.equal(await A(() => document.querySelector(".ws-folded")?.textContent), "+3");
  // selecting a hidden child unfolds it
  await A(() => { const a = window.__maeve; a.select(a.allWs().find((w) => w.name === "grandkid")); a.refresh(true); });
  assert.equal((await tree(win)).length, 5);

  // drag-and-drop's moves: into another workspace, out a level, and not into itself
  await A(() => { const a = window.__maeve; const w = (n) => a.allWs().find((x) => x.name === n); a.placeWs(w("other"), { into: w("kid2") }); });
  await A(() => { const a = window.__maeve; const w = (n) => a.allWs().find((x) => x.name === n); a.placeWs(w("parent"), { into: w("grandkid") }); });
  assert.deepEqual(await tree(win), [[0, "parent"], [1, "kid1"], [2, "grandkid"], [1, "kid2"], [2, "other"]]);
  await A(() => { const a = window.__maeve; a.outdent(a.allWs().find((x) => x.name === "kid1")); });
  assert.deepEqual(await tree(win), [[0, "parent"], [1, "kid2"], [2, "other"], [0, "kid1"], [1, "grandkid"]]);
  await A(() => { const a = window.__maeve; a.indent(a.allWs().find((x) => x.name === "kid1")); });
  assert.deepEqual(await tree(win), [[0, "parent"], [1, "kid2"], [2, "other"], [1, "kid1"], [2, "grandkid"]]);

  // closing a parent moves its children up into its place
  await A(() => window.__maeve.allWs().find((x) => x.name === "kid2").close());
  await until(() => A(() => window.__maeve.allWs().length === 4));
  await A(() => window.__maeve.refresh(true));
  assert.deepEqual(await tree(win), [[0, "parent"], [1, "other"], [1, "kid1"], [2, "grandkid"]]);

  // fold kid1, quit, and it all comes back
  await A(() => { const a = window.__maeve; a.select(a.allWs()[0]); a.toggleSubtree(a.allWs().find((x) => x.name === "kid1")); });
  await app.close();
  const saved = JSON.parse(fs.readFileSync(require("path").join(dirs.state, "session.json"), "utf8"));
  assert.equal(saved.groups[0].workspaces[0].children[1].children[0].name, "grandkid");
  ({ app, win } = await launch(dirs));
  await until(() => A(() => window.__maeve.allWs().length === 4));
  await A(() => window.__maeve.refresh(true));
  assert.deepEqual(await tree(win), [[0, "parent"], [1, "other"], [1, "kid1"]]);
  await app.close();
});

test("agent status: routed by session id, and the agent's own spinner word", { timeout: 60_000 }, async () => {
  const net = require("net");
  const path = require("path");
  const dirs = tempDirs();
  const fake = path.join(dirs.base, "fakebin");
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, "claude"),
    "#!/bin/sh\nprintf '\\n✻ Nucleating… (3s · esc to interrupt)\\n\\n> \\n'\nsleep 300\n", { mode: 0o755 });
  const { app, win } = await launch(dirs);
  await sleep(800);

  // a hook from a reattached session: an old pane id, and the session this pane has
  const SID = "11111111-2222-4333-8444-555555555555";
  await win.evaluate((sid) => { window.__maeve.cur.panes[0].claude = sid; }, SID);
  const batch = [
    { cmd: "set-status", surface: "0123456789ab", key: "claude", value: "Running", color: "green", icon: "spinner", priority: 100 },
    { cmd: "claude-session", surface: "0123456789ab", session_id: SID, ended: false },
  ].map((m) => JSON.stringify(m)).join("\n");
  await new Promise((resolve, reject) => {
    const c = net.createConnection(path.join(dirs.run, "maeve.sock"), () => c.end(batch));
    c.on("close", resolve);
    c.on("error", reject);
  });
  await until(() => win.evaluate(() => /Running/.test(document.querySelector(".ws-row")?.textContent || "")));
  await win.evaluate(() => { const p = window.__maeve.cur.panes[0]; p.status = {}; });

  // an agent working: the sidebar shows its word, not a made-up one
  await type(win, `${fake}/claude\r`);
  await until(() => win.evaluate(() => /Nucleating/.test(document.querySelector(".ws-row")?.textContent || "")), 10_000);
  await app.close();
});
