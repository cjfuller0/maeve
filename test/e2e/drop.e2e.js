const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, screenText, waitForText, type } = require("./harness");

/** Like waitForText, for text that wraps in a narrow pane. */
async function waitForWrapped(win, re) {
  let t = "";
  for (let i = 0; i < 60; i++) {
    t = (await screenText(win)).replace(/\n/g, "");
    if (re.test(t)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timed out waiting for ${re} in:\n${t}`);
}

test("files dropped on a terminal type their paths", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  const odd = path.join(dirs.base, "it's a (new) $file & é.txt");
  const plain = path.join(dirs.base, "two.txt");
  const nasty = path.join(dirs.base, "a\ntouch OOPS\nb");
  fs.writeFileSync(odd, "first-file\n");
  fs.writeFileSync(plain, "second-file\n");
  fs.writeFileSync(nasty, "third-file\n");
  const { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 800));
  await waitForText(win, /\$ /);
  await win.evaluate(() => window.__maeve.command("split-right"));
  await win.waitForFunction(() => window.__maeve.cur.panes.length === 2);
  await waitForText(win, /\$ /, 1);

  // a real drag from outside the window, as the file manager's would arrive
  const cdp = await win.context().newCDPSession(win);
  const drag = async (kinds, sel, data) => {
    const b = await win.locator(sel).first().boundingBox();
    for (const t of kinds) {
      await cdp.send("Input.dispatchDragEvent", { type: t, x: b.x + b.width / 2, y: b.y + b.height / 2, data: { items: [], dragOperationsMask: 1, ...data } });
    }
  };
  const drop = (sel, data) => drag(["dragEnter", "dragOver", "drop"], sel, data);
  const focused = () => win.evaluate(() => { const c = window.__maeve.cur; return c.panes.indexOf(c.focused); });

  // onto the pane that isn't focused: it gets the focus and both paths
  await type(win, "");
  assert.equal(await focused(), 1);
  await win.evaluate(() => window.maeve.write(window.__maeve.cur.panes[0].id, "cat "));
  await drag(["dragEnter", "dragOver"], ".pane", { files: [odd, plain] });
  assert.equal(await win.locator(".pane.drop-file").count(), 1);
  await drag(["drop"], ".pane", { files: [odd, plain] });
  await win.waitForFunction(() => window.__maeve.cur.focused === window.__maeve.cur.panes[0]);
  await waitForWrapped(win, /two\.txt/);
  assert.equal(await win.locator(".pane.drop-file").count(), 0);
  await type(win, "\r");
  await waitForText(win, /first-file\s+second-file/);

  // a line break in a name doesn't run anything
  await type(win, "clear; cat ");
  await drop(".pane", { files: [nasty] });
  await waitForWrapped(win, /touch OOPS/);
  await new Promise((r) => setTimeout(r, 300));
  await type(win, "\r");
  await waitForText(win, /third-file/);
  assert.equal(fs.existsSync(path.join(dirs.work, "OOPS")), false);

  // a picture from a web page has no path: it is saved to a file first
  await type(win, "clear; cat ");
  await win.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["from-the-web\n"], "../cat pic.png"));
    document.querySelector(".pane .term").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await waitForWrapped(win, /cat_pic\.png/);
  await type(win, "\r");
  await waitForText(win, /from-the-web/);

  // elsewhere in the window a file does nothing
  await drop(".side-top", { files: [plain] });
  await new Promise((r) => setTimeout(r, 300));
  assert.match(win.url(), /index\.html$/);
  await app.close();
});
