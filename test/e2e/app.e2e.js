const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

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

const size = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 760));

test("workspaces, splits, the maeve CLI, agents, usage, groups, quit and restore", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  // a fake agent: a script called `claude` that just waits
  const fake = path.join(dirs.base, "fakebin");
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, "claude"), "#!/bin/sh\necho fake-claude-running\nsleep 300\n", { mode: 0o755 });

  let { app, win } = await launch(dirs);
  await size(app);

  // the `maeve` CLI from inside a pane talks to this Maeve
  await type(win, "maeve set-status build 'Tests pass' --color green && maeve log --level success --source ci 'all good'\r");
  await until(() => win.evaluate(() => document.querySelector(".pill")?.textContent));
  assert.match(await win.textContent(".ws-row"), /Tests pass/);
  assert.match(await win.textContent(".ws-log"), /ci: all good/);

  // a split, and an agent in the new pane
  await win.evaluate(() => window.__maeve.command("split-right"));
  await until(() => win.evaluate(() => window.__maeve.cur.panes.length === 2));
  await sleep(800);
  await type(win, `${fake}/claude\r`);
  await waitForText(win, /fake-claude-running/, 1);
  // the sidebar shows Claude's logo for this workspace, and the usage panel lists Claude
  await until(() => win.evaluate(() => !!document.querySelector(".ws-row .vendor-icon[title='Claude']")), 8000);
  await until(() => win.evaluate(() => /Claude/.test(document.querySelector(".usage")?.textContent || "")), 8000);

  // a second workspace from the CLI, in a group
  await win.evaluate(() => window.__maeve.focusPane(window.__maeve.cur.panes[0]));
  await sleep(300);
  await type(win, "maeve new --name second --group Infra\r");
  await until(() => win.evaluate(() => window.__maeve.allWs().length === 2));
  assert.equal(await win.evaluate(() => window.__maeve.cur.displayName()), "second");
  assert.match(await win.textContent(".ws-list"), /INFRA/);

  // take it out of its group again: workspaces don't need one
  await win.evaluate(() => { const a = window.__maeve; a.placeWs(a.cur, { group: a.groups[0] }); });
  assert.equal(await win.evaluate(() => window.__maeve.cur.group.name), null);
  await win.evaluate(() => { const a = window.__maeve; a.placeWs(a.cur, { group: a.groups.find((g) => g.name === "Infra") }); });

  await sleep(500);
  await win.screenshot({ path: path.join(dirs.base, "app.png") });
  console.log("screenshot:", path.join(dirs.base, "app.png"));

  // quit: the session is saved with both workspaces, the split and the group
  await app.close();
  const saved = JSON.parse(fs.readFileSync(path.join(dirs.state, "session.json"), "utf8"));
  const names = saved.groups.flatMap((g) => g.workspaces.map((w) => [g.name, w.name]));
  assert.deepEqual(names, [[null, null], ["Infra", "second"]]);
  assert.equal(saved.groups[0].workspaces[0].layout.split, "h");

  // relaunch: everything comes back
  ({ app, win } = await launch(dirs));
  await size(app);
  const restored = await win.evaluate(() => window.__maeve.allWs().map((w) => [w.group.name, w.panes.length, w.displayName()]));
  assert.deepEqual(restored.map((r) => r.slice(0, 2)), [[null, 2], ["Infra", 1]]);
  await sleep(1200);
  await win.screenshot({ path: path.join(dirs.base, "restored.png") });
  await app.close();
});
