const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

test("tabs, palette, review, worktrees, own shortcuts and sidebar settings", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  const conf = path.join(dirs.state, "maeve.conf");
  fs.writeFileSync(conf, "shortcuts = new-tab: Ctrl+Alt+Y, find: none\nsidebar-position = right\nsidebar-text-size = 120\nkeep-last-screen = true\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: dirs.work });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dirs.work, "a.js"), "one\ntwo\n");
  fs.mkdirSync(path.join(dirs.work, ".maeve"));
  fs.writeFileSync(path.join(dirs.work, ".maeve", "commands"), "Say hello = echo hel''lo\n");
  git("add", "."); git("commit", "-qm", "1");
  let { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_STATE_DIR: dirs.state, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve({ code: e ? e.code : 0, out: out.trim(), err: err.trim() })).stdin.end();
  });
  assert.ok(await win.evaluate(() => document.querySelector(".sidebar").getBoundingClientRect().left > 600), "on the right");
  assert.match((await maeve("config", "keys")).out, /new-tab +Ctrl\+Alt\+Y/);

  // a full-screen program's last screen stays
  await type(win, "printf '\\e[?1049h\\e[Hinside the program'; sleep 0.5; printf '\\e[?1049l'; echo af''ter\r");
  await waitForText(win, /inside the program\s[\s\S]*after/);

  // tabs: each with its own splits
  await win.evaluate(() => window.__maeve.cur.focused.focus());
  await win.keyboard.press("Control+Alt+y");
  await win.evaluate(() => window.__maeve.cur.tabs.length === 1 && window.__maeve.command("new-tab")); // headless has no menu to take it
  await win.waitForFunction(() => window.__maeve.cur.tabs.length === 2 && document.querySelectorAll(".tab").length === 2);
  await win.evaluate(() => window.__maeve.command("split-down"));
  assert.equal(await win.evaluate(() => window.__maeve.cur.panes.length), 3);
  await win.click(".tab >> nth=0");
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.id), me);
  const { out: t3 } = await maeve("tab", "--background", "echo", "third");
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.id), me);
  await maeve("wait", t3, "--for", "third", "--now");
  await maeve("close", t3);
  await win.waitForFunction(() => window.__maeve.cur.tabs.length === 2);

  // the palette: a project's own command
  await win.evaluate(() => window.__maeve.command("command-palette"));
  await win.waitForSelector(".pal-item >> text=Say hello");
  await win.screenshot({ path: path.join(dirs.base, "palette.png") });
  await win.keyboard.type("say");
  await win.keyboard.press("Enter");
  await win.waitForFunction(() => window.__maeve.cur.tabs.length === 3 && /^hello$/m.test(window.__maeve.cur.focused.text()));
  await win.evaluate(() => window.__maeve.cur.closeTab(window.__maeve.cur.tab));
  await win.waitForFunction(() => window.__maeve.cur.tabs.length === 2);
  await win.evaluate((id) => window.__maeve.focusPane(window.__maeve.panesById.get(id)), me);

  // review: comment, and it goes to the agent
  fs.writeFileSync(path.join(dirs.work, "a.js"), "one\n2 <b>\n");
  await win.evaluate(() => window.__maeve.command("review-changes"));
  await win.waitForSelector(".rv-line.add");
  assert.match(await win.textContent(".rv-line.add"), /2 <b>/);
  await win.click(".rv-line.add");
  await win.keyboard.type("Say two");
  await win.keyboard.press("Enter");
  await win.waitForSelector(".rv-comment");
  await win.screenshot({ path: path.join(dirs.base, "review.png") });
  await maeve("send", me, "exec -a claude cat");
  await win.waitForFunction((id) => window.__maeve.panesById.get(id).vendors.includes("claude"), me);
  await win.click(".rv-comment");
  await win.keyboard.press("Escape");
  await win.click("text=Send 1 comment");
  await win.waitForFunction((id) => /a\.js:2 `2 <b>`\n\s+Say two/.test(window.__maeve.panesById.get(id).text()), me);

  // a worktree is a child workspace on its branch
  const w = await maeve("worktree", "feat/y", "--background", "pwd");
  assert.equal(w.err, `${dirs.work}.worktrees/feat-y`);
  await win.waitForFunction(() => window.__maeve.cur.children[0]?.branch === "feat/y", null, { timeout: 15_000 });
  await win.screenshot({ path: path.join(dirs.base, "all.png") });
  console.log("screenshots:", dirs.base);

  // it all comes back
  await app.close();
  ({ app, win } = await launch(dirs));
  assert.deepEqual(await win.evaluate(() => window.__maeve.allWs().map((x) => [x.tabs.length, x.panes.map((p) => p.kind || "terminal").sort()])),
    [[2, ["review", "terminal", "terminal", "terminal"]], [1, ["terminal"]]]);
  await app.close();
});
