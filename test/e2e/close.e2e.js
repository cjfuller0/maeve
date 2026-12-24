const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("workspaces close from the sidebar, and ask while an agent works", { timeout: 50_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(8000);
  await waitForText(win, /\$ /);
  await win.evaluate(() => { for (const name of ["one", "two", "three"]) window.__maeve.newWorkspace({ name }); });
  const names = () => win.$$eval(".ws-row .ws-title", (all) => all.map((e) => e.textContent));
  const gone = (name) => win.waitForFunction((n) => ![...document.querySelectorAll(".ws-title")].some((e) => e.textContent === n), name);
  const row = (name) => `.ws-row:has(.ws-title:text-is("${name}"))`;
  assert.equal(await win.isVisible(`${row("one")} .ws-close`), false);
  await win.hover(row("one"));
  await win.click(`${row("one")} .ws-close`);
  await win.waitForSelector(".dlg >> text=Close one?");
  await win.screenshot({ path: path.join(dirs.base, "close.png") });
  console.log("screenshot:", path.join(dirs.base, "close.png"));
  // ticked but cancelled: nothing changes
  const how = () => win.evaluate(() => window.__maeve.settings["confirm-close"]);
  await win.check(".dlg-check input");
  await win.keyboard.press("Escape");
  assert.ok((await names()).includes("one"));
  assert.equal(await how(), "always");
  // its only pane, closed with the shortcut, asks too
  await win.evaluate(() => { const a = window.__maeve; a.select(a.allWs().at(-1)); a.command("close-pane"); });
  await win.waitForSelector(".dlg >> text=Close three?");
  await win.click(".dlg >> text=Cancel");
  await win.hover(row("one"));
  await win.click(`${row("one")} .ws-close`);
  await win.check(".dlg-check input");
  await win.click(".dlg .dlg-ok");
  await win.waitForFunction(() => window.__maeve.settings["confirm-close"] === "never");
  assert.match(fs.readFileSync(path.join(dirs.state, "maeve.conf"), "utf8"), /^confirm-close = never$/m);
  await gone("one");
  assert.equal(await win.evaluate(() => window.__maeve.cur.displayName()), "three", "still where it was");
  await win.click(row("two"), { button: "middle" });
  await gone("two");
  // an agent at work
  await win.evaluate(() => window.__maeve.changeSettings({ "confirm-close": "working" }));
  await win.evaluate(() => {
    const p = window.__maeve.cur.panes[0];
    Object.defineProperty(p, "vendors", { get: () => ["codex"], set() {} });
    Object.defineProperty(p, "asking", { get: () => ({ t: Date.now(), text: "?" }), set() {} });
  });
  await win.hover(row("three"));
  await win.hover(row("three"));
  await win.click(`${row("three")} .ws-close`);
  await win.waitForSelector(".dlg >> text=Codex is in the middle of something");
  await win.keyboard.press("Escape");
  assert.ok((await names()).includes("three"));
  await win.click(`${row("three")} .ws-close`);
  await win.click(".dlg .dlg-ok");
  await gone("three");
  assert.equal((await names()).length, 1);
  await app.close();
});

test("a group closes with its workspaces, and says how many first", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(8000);
  await waitForText(win, /\$ /);
  await win.evaluate(() => {
    const a = window.__maeve;
    a.changeSettings({ "confirm-close": "never" }); // about single workspaces: a group asks still
    a.cur.name = "stays";
    const group = a.newGroup({ name: "Work" });
    const one = a.newWorkspace({ name: "one", group, root: true });
    a.newWorkspace({ name: "child", parent: one });
    a.newWorkspace({ name: "two", group, root: true });
    a.newGroup({ name: "Empty" });
  });
  const names = () => win.evaluate(() => window.__maeve.allWs().map((ws) => ws.displayName()));
  const groups = () => win.evaluate(() => window.__maeve.groups.slice(1).map((g) => g.name));
  const row = (name) => `.grp-row:has(.grp-name:text-is("${name}"))`;
  const close = async (name) => { await win.hover(row(name)); await win.click(`${row(name)} .grp-close`); };
  assert.equal(await win.isVisible(`${row("WORK")} .grp-close`), false);

  // nothing in it: nothing to ask
  await close("EMPTY");
  await win.waitForFunction(() => window.__maeve.groups.length === 2);
  assert.equal(await win.$(".dlg"), null);

  await close("WORK");
  await win.waitForSelector(".dlg >> text=This closes 3 workspaces.");
  await win.screenshot({ path: path.join(dirs.base, "close-group.png") });
  console.log("screenshot:", path.join(dirs.base, "close-group.png"));
  await win.keyboard.press("Escape");
  assert.deepEqual(await names(), ["stays", "one", "child", "two"]);
  await win.hover(row("WORK"));
  await win.screenshot({ path: path.join(dirs.base, "group-hover.png") });

  await close("WORK");
  await win.click(".dlg .dlg-ok");
  await win.waitForFunction(() => window.__maeve.allWs().length === 1);
  assert.deepEqual(await names(), ["stays"]);
  assert.deepEqual(await groups(), []);
  assert.equal(await win.evaluate(() => window.__maeve.cur.displayName()), "stays");

  // reopened one by one, they are in their group again
  for (let i = 0; i < 3; i++) await win.evaluate(() => window.__maeve.reopen());
  assert.deepEqual(await names(), ["stays", "one", "child", "two"]);
  assert.deepEqual(await groups(), ["Work"]);

  // everything in the window: it stays open, with a new workspace
  await win.evaluate(() => { const a = window.__maeve; a.placeWs(a.allWs()[0], { group: a.groups[1] }); });
  await win.click(row("WORK"), { button: "middle" });
  await win.waitForSelector(".dlg >> text=This closes 4 workspaces.");
  await win.click(".dlg .dlg-ok");
  await win.waitForFunction(() => window.__maeve.allWs().length === 1 && window.__maeve.groups.length === 1);
  assert.ok(!(await names()).includes("stays"));
  await app.close();
});
