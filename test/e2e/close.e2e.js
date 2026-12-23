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
