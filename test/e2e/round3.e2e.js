const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

const open = async (dirs) => {
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(8000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  return { app, win, errors, set: (s) => win.evaluate((s) => window.__maeve.changeSettings(s), s), cmd: (c, a) => win.evaluate(([c, a]) => window.__maeve.command(c, a), [c, a]) };
};

test("looks: dividers, colours, icons, a theme for one workspace, only the terminals", { timeout: 50_000 }, async () => {
  const dirs = tempDirs();
  const { app, win, errors, set, cmd } = await open(dirs);
  const css = (sel, prop, pseudo) => win.evaluate(([s, p, x]) => getComputedStyle(document.querySelector(s), x)[p], [sel, prop, pseudo]);
  await win.evaluate(() => window.__maeve.cur.split("h"));
  await set({ "divider-colour": "#ff8800", "divider-width": 4, "selected-colour": "red", "status-colours": "ready: #123456" });
  assert.deepEqual([await css(".divider", "backgroundColor", "::after"), await css(".divider", "width", "::after")], ["rgb(255, 136, 0)", "4px"]);
  await win.evaluate(() => { const a = window.__maeve; a.style(a.cur, { icon: "🐐 goat", theme: "maeve light" }); a.cur.panes[0].status.x = { value: "Ready", color: "blue" }; a.refresh(true); });
  assert.equal(await win.textContent(".ws-icon"), "🐐");
  assert.equal(await css(".pill", "color"), "rgb(18, 52, 86)");
  const looks = () => win.evaluate(() => { const a = window.__maeve; return [a.cur.panes.every((p) => !p.dark), a.theme.dark, a.serialize().groups[0].workspaces[0].theme, a.serialize().groups[0].workspaces[0].icon]; });
  assert.deepEqual(await looks(), [true, true, "Maeve Light", "🐐"]);
  await assert.rejects(win.evaluate(() => window.__maeve.style(window.__maeve.cur, { theme: "nope" })), /no theme is called/);
  await win.screenshot({ path: path.join(dirs.base, "looks3.png") });
  console.log("screenshot:", path.join(dirs.base, "looks3.png"));
  await cmd("focus-mode");
  assert.deepEqual([await win.isVisible(".sidebar"), await win.isVisible(".main-top")], [false, false]);
  await cmd("focus-mode");
  assert.equal(await win.isVisible(".sidebar"), true);
  await set({ "show-top-bar": false });
  assert.deepEqual([await win.isVisible(".sidebar"), await win.isVisible(".main-top")], [true, false]);
  assert.deepEqual(errors, []);
  await app.close();
  const again = await open(dirs);
  assert.deepEqual(await again.win.evaluate(() => { const w = window.__maeve.cur; return [w.theme, w.icon, w.panes.every((p) => !p.dark)]; }), ["Maeve Light", "🐐", true]);
  await again.app.close();
});

test("moving about: last workspace, tabs by number, swipes, even and growing panes, one line", { timeout: 50_000 }, async () => {
  const dirs = tempDirs();
  const { app, win, errors, set, cmd } = await open(dirs);
  const at = () => win.evaluate(() => window.__maeve.cur.displayName());
  await win.evaluate(() => { for (const name of ["one", "two", "three"]) window.__maeve.newWorkspace({ name }); });
  await cmd("select-workspace", 2);
  await cmd("last-workspace");
  assert.equal(await at(), "three");
  await cmd("last-workspace");
  assert.equal(await at(), "one");
  // the menu has the keys the settings say
  await set({ "workspace-keys": "ctrl", "tab-keys": "alt" });
  const keys = () => app.evaluate(({ Menu }) => { const all = []; const walk = (m) => m.items.forEach((i) => { all.push([i.label, i.accelerator]); if (i.submenu) walk(i.submenu); }); walk(Menu.getApplicationMenu()); return Object.fromEntries(all); });
  for (let i = 0; i < 30 && (await keys())["Workspace 2"] !== "Ctrl+2"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([(await keys())["Workspace 2"], (await keys())["Tab 3"]], ["Ctrl+2", "Alt+3"]);
  // tabs, by number and by swipe
  await cmd("new-tab"); await cmd("new-tab");
  const tab = () => win.evaluate(() => window.__maeve.cur.tabs.indexOf(window.__maeve.cur.tab));
  await cmd("select-tab", 1);
  assert.equal(await tab(), 0);
  const swipe = (dx, dy = 0) => win.evaluate(([dx, dy]) => { for (let i = 0; i < 10; i++) document.querySelector(".stack").dispatchEvent(new WheelEvent("wheel", { deltaX: dx, deltaY: dy, bubbles: true })); }, [dx, dy]);
  await swipe(60);
  assert.equal(await tab(), 1, "one step for a swipe, however long");
  await new Promise((r) => setTimeout(r, 300));
  await swipe(20, 60);
  assert.equal(await tab(), 1, "scrolling isn't a swipe");
  await new Promise((r) => setTimeout(r, 300));
  await swipe(-60);
  assert.equal(await tab(), 0);
  // a Russian keyboard
  await win.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Щ", code: "KeyO", [window.__maeve.env.platform === "darwin" ? "metaKey" : "ctrlKey"]: true, shiftKey: true, bubbles: true, cancelable: true })));
  assert.equal(await win.evaluate(() => window.__maeve.cur.tabs.length), 4);
  // even, then growing
  const widths = () => win.evaluate(() => [...window.__maeve.cur.tab.el.querySelectorAll(".pane")].map((e) => Math.round(e.offsetWidth)));
  await set({ "even-splits": true });
  for (let i = 0; i < 2; i++) await win.evaluate(() => window.__maeve.cur.split("h"));
  let w = await widths();
  assert.ok(w.length === 3 && Math.max(...w) - Math.min(...w) < 20, `even: ${w}`);
  await set({ "grow-focused": 70 });
  await win.evaluate(() => window.__maeve.cur.panes.at(-3).focus());
  await win.waitForFunction(() => { const all = [...window.__maeve.cur.tab.el.querySelectorAll(".pane")].map((e) => e.offsetWidth); return Math.max(...all) > 0.6 * all.reduce((a, b) => a + b); });
  // one line of a wrapped command
  await win.evaluate(async () => {
    const p = window.__maeve.cur.focused;
    window.copied = [];
    await new Promise((r) => setTimeout(r, 700)); // the shell draws its prompt again after a resize
    navigator.clipboard.writeText = async (t) => void window.copied.push(t);
    await new Promise((r) => p.term.write("\x1b[2J\x1b[H  git log \\\r\n    --oneline", r));
    p.term.selectLines(0, 1);
    window.__maeve.command("copy-one-line");
  });
  assert.deepEqual(await win.evaluate(() => window.copied), ["git log --oneline"]);
  assert.deepEqual(errors, []);
  await app.close();
});

test("without a session or agents to resume; closing asks as it is told; see-through", { timeout: 50_000 }, async () => {
  const dirs = tempDirs();
  let { app, win, set, cmd, errors } = await open(dirs);
  await win.evaluate(() => window.__maeve.newWorkspace({ name: "named" }));
  await set({ "confirm-close": "always", "keep-running": false, "background-opacity": 70 });
  await cmd("close-workspace");
  await win.waitForSelector(".dlg >> text=Close named?");
  await win.keyboard.press("Escape");
  await set({ "restore-session": false });
  await win.evaluate(() => window.__maeve.save?.());
  await app.close();
  assert.match(fs.readFileSync(path.join(dirs.state, "maeve.conf"), "utf8"), /^restore-session = false/m);
  ({ app, win, errors } = await open(dirs));
  assert.equal(await win.evaluate(() => window.__maeve.allWs().length), 1);
  assert.equal(await win.evaluate(() => window.__maeve.cur.name), null);
  const see = await win.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector(".main")).backgroundColor, window.__maeve.cur.panes[0].term.options.theme.background]);
  assert.equal(see[0], "rgba(0, 0, 0, 0)");
  assert.match(see[1], /0\.7\)$/);
  assert.equal(see[2], "rgba(0, 0, 0, 0)");
  assert.deepEqual(errors, []);
  await app.close();
});
