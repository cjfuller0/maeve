const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

test("Jira tickets that a conversation is about are linked in the sidebar", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  dirs.home = path.join(dirs.base, "home");
  const sid = "12345678-1234-1234-1234-123456789abc";
  const log = path.join(dirs.home, ".claude", "projects", "-p", `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const say = (text) => fs.appendFileSync(log, `${JSON.stringify({ type: "user", cwd: dirs.work, message: { content: text } })}\n`);
  say("let's do the jira ticket WEB-12");
  const bin = path.join(dirs.base, "claude");
  fs.writeFileSync(bin, "#!/bin/bash\necho ready; while read -r l; do echo \"$l\"; done\n", { mode: 0o755 });
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(12_000);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  await waitForText(win, /\$ /);
  await type(win, `${bin}\r`);
  await waitForText(win, /ready/);
  await win.evaluate((s) => { const a = window.__maeve; a.cur.panes[0].claude = s; window.opened = []; a.openLink = (u) => window.opened.push(u); }, sid);
  // known to be a ticket, but not where: the first click asks
  await win.click(".ws-ticket >> text=WEB-12");
  await win.fill(".dlg-input", "acme.atlassian.net/jira/for-you");
  await win.keyboard.press("Enter");
  await win.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await win.evaluate(() => window.opened), ["https://acme.atlassian.net/browse/WEB-12"]);
  assert.match(fs.readFileSync(path.join(dirs.state, "maeve.conf"), "utf8"), /^jira-url = https:\/\/acme\.atlassian\.net$/m);
  // another one, by its link; then it is said not to be about the first
  say("and https://other.atlassian.net/browse/OPS-3 as well");
  await win.click(".ws-ticket >> text=OPS-3");
  assert.equal(await win.evaluate(() => window.opened[1]), "https://other.atlassian.net/browse/OPS-3");
  await win.screenshot({ path: path.join(dirs.base, "tickets.png") });
  console.log("screenshot:", path.join(dirs.base, "tickets.png"));
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler("menu:popup"); ipcMain.handle("menu:popup", () => "not"); });
  await win.click(".ws-ticket >> text=WEB-12", { button: "right" });
  await win.waitForFunction(() => document.querySelectorAll(".ws-ticket").length === 1);
  assert.deepEqual(await win.evaluate(() => window.__maeve.serialize().groups[0].workspaces[0].notTickets), ["WEB-12"]);
  await win.evaluate(() => window.__maeve.changeSettings({ "show-tickets": false }));
  await win.waitForFunction(() => !document.querySelector(".ws-ticket"));
  assert.deepEqual(errors, []);
  await app.close();
});
