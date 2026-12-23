const test = require("node:test");
const assert = require("node:assert/strict");
const { launch, tempDirs, waitForText } = require("./harness");

test("archived workspaces come back, after a restart too; OSC 99; unread; find next", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  const id = await win.evaluate(() => { const a = window.__maeve; a.newWorkspace({ name: "other", select: false }); a.cur.name = "away"; return a.cur.focused.id; });
  const notes = () => win.evaluate(() => window.__maeve.notes.map((n) => [n.title, n.body]));
  await win.evaluate((i) => {
    const a = window.__maeve; const p = a.panesById.get(i);
    a.winFocused = false; // so that they count as unseen
    const b64 = btoa("two");
    p.term.write(`\x1b]99;i=1:d=0;Ti\x1b\\\x1b]99;i=1:d=0;tle\x1b\\\x1b]99;i=1:p=body:e=1;${b64}\x1b\\\x1b]99;;just this\x07\x1b]99;i=2:p=close;x\x07`);
  }, id);
  await win.waitForFunction(() => window.__maeve.notes.length === 2);
  assert.deepEqual(await notes(), [["", "just this"], ["Title", "two"]]);

  const unread = () => win.evaluate((i) => !!window.__maeve.panesById.get(i).unreadAt, id);
  await win.evaluate((i) => window.__maeve.markRead(window.__maeve.panesById.get(i)), id);
  await win.evaluate(() => window.__maeve.command("toggle-unread"));
  assert.equal(await unread(), true);
  await win.evaluate(() => window.__maeve.command("toggle-unread"));
  assert.equal(await unread(), false);

  await win.evaluate((i) => window.maeve.write(i, "clear; echo needle; echo x; echo needle\r"), id);
  await waitForText(win, /^needle\nx\nneedle/m);
  const row = () => win.evaluate((i) => window.__maeve.panesById.get(i).term.getSelectionPosition()?.start.y, id);
  await win.evaluate(() => { window.__maeve.lastFind = "needle"; window.__maeve.command("find-next"); });
  const first = await row();
  await win.evaluate(() => window.__maeve.command("find-next"));
  assert.equal(await row(), first + 2);
  await win.evaluate(() => window.__maeve.command("find-prev"));
  assert.equal(await row(), first);

  await win.evaluate(() => { window.__maeve.cur.focused.resume = "echo back again"; return window.__maeve.archive(window.__maeve.cur); });
  await win.waitForFunction(() => window.__maeve.allWs().length === 1);
  await win.waitForTimeout(600);
  await app.close();
  ({ app, win } = await launch(dirs));
  // the last one: there is always one left
  await win.evaluate(() => window.__maeve.archive(window.__maeve.cur));
  await win.waitForFunction(() => window.__maeve.archived.length === 2 && window.__maeve.allWs().length === 1);
  await win.evaluate(() => window.__maeve.unarchive(window.__maeve.archived[0]));
  await win.waitForFunction(() => window.__maeve.cur.displayName() === "away");
  await waitForText(win, /^back again/m);
  assert.equal(await win.evaluate(() => window.__maeve.archived.length), 1);
  await app.close();
});
