const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { launch, tempDirs, waitForText } = require("./harness");

test("source control, notes, status bar, highlights and pictures", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const at = (...p) => path.join(dirs.work, ...p);
  const git = (...a) => execFileSync("git", ["-c", "commit.gpgsign=false", ...a], { cwd: dirs.work, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"], ["commit.gpgsign", "false"]]) git("config", k, v);
  fs.writeFileSync(at("a.txt"), "one\n");
  fs.writeFileSync(at("b.txt"), "one\n");
  git("add", "."); git("commit", "-qm", "the start");
  fs.writeFileSync(at("a.txt"), "two\n");
  fs.writeFileSync(at("b.txt"), "two\n");
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(9000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const pane = await win.evaluate(() => window.__maeve.cur.focused.id);
  const type = (text) => win.evaluate(([id, t]) => window.maeve.write(id, t), [pane, text]);

  // highlights, the status bar, and a picture
  await type("maeve config set highlights 'oops: red'; maeve config set status-bar on; maeve config set status-command 'echo own-$((40+2))'\r");
  await win.waitForSelector(".foot .foot-own >> text=own-42", { timeout: 12_000 });
  await win.waitForSelector(".foot >> text=⎇ main");
  await type("echo an o''ops here; (exit 7)\r");
  await win.waitForSelector(".foot >> text=✗ exit 7");
  await win.waitForFunction((id) => [...window.__maeve.panesById.get(id).painted.values()].some((x) => x.text === "an oops here" && x.all.length === 1), pane);
  const gif = "R0lGODdhAQABAIAAAP8AAAAAACwAAAAAAQABAAACAkQBADs=";
  await type(`printf '\\e]1337;File=inline=1;size=35;width=4;height=2:${gif}\\a\\n'\r`);
  await win.waitForSelector(".xterm-image-layer", { state: "attached" });
  await type("printf '\\ePq#0;2;100;0;0#0!40~-!40~\\e\\\\\\n'; echo six''el done\r");
  await waitForText(win, /sixel done/);

  // notes: they are the workspace's, and stay when the pane closes
  await type(`maeve note remember the milk; maeve note > note.out\r`);
  for (let i = 0; i < 40 && !(fs.existsSync(at("note.out")) && fs.readFileSync(at("note.out"), "utf8")); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(at("note.out"), "utf8"), "remember the milk\n");
  fs.rmSync(at("note.out"));
  await win.evaluate(() => window.__maeve.command("notes"));
  await win.fill(".nt-text", "remember the milk\nand tea");
  assert.equal(await win.evaluate(() => window.__maeve.serialize().groups[0].workspaces[0].notes), "remember the milk\nand tea");
  await win.click(".notes .br-btn");
  await win.evaluate(() => window.__maeve.command("notes"));
  assert.equal(await win.inputValue(".nt-text"), "remember the milk\nand tea");
  await win.click(".notes .br-btn");

  // one file of two; then the other is discarded
  await win.evaluate(() => window.__maeve.command("review-changes"));
  await win.uncheck('.rv-pick[aria-label^="b.txt"]');
  await win.click(".review .set-btn >> text=Commit…");
  await win.waitForSelector(".dlg >> text=Commit 1 file");
  await win.screenshot({ path: path.join(dirs.base, "source.png") });
  console.log("screenshot:", path.join(dirs.base, "source.png"));
  await win.fill(".dlg-input", "only a");
  await win.keyboard.press("Enter");
  await win.waitForFunction(() => /Committed/.test(document.querySelector(".rv-sum").textContent) && document.querySelectorAll(".rv-file").length === 1);
  assert.equal(git("show", "--name-only", "--format=").trim(), "a.txt");
  await win.hover(".rv-name");
  await win.click(".rv-act >> text=Discard");
  await win.click(".dlg .dlg-ok");
  await win.waitForSelector(".review >> text=No changes");
  assert.equal(fs.readFileSync(at("b.txt"), "utf8"), "one\n");
  // history
  await win.selectOption(".review select", "log");
  await win.waitForSelector(".rv-log >> text=the start");
  await win.click(".rv-log >> text=only a");
  await win.waitForSelector(".rv-message >> text=only a");
  await win.waitForSelector(".rv-line.add >> text=two");
  assert.equal(await win.$(".rv-pick"), null);
  await win.click(".rv-message .set-btn");
  await win.waitForSelector(".rv-log");
  assert.deepEqual(errors, []);
  await app.close();
});
