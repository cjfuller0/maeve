const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("search everywhere and command marks", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  dirs.home = path.join(dirs.base, "home");
  const past = path.join(dirs.home, ".claude", "projects", "-p");
  fs.mkdirSync(past, { recursive: true });
  fs.writeFileSync(path.join(past, "12345678-1234-1234-1234-123456789abc.jsonl"), `${JSON.stringify({ type: "user", cwd: dirs.work, message: { content: "talk about flamingos" } })}\n`);
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(9000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const type = (text) => win.evaluate((t) => window.maeve.write(window.__maeve.cur.focused.id, t), text);
  const until = (f, arg) => win.waitForFunction(f, arg);

  // marks
  await type("echo pink fla''mingos; seq 60\r");
  await until(() => window.__maeve.cur.focused.marks.last()?.running === false);
  assert.match(await win.evaluate(() => window.__maeve.cur.focused.marks.last().output), /^pink flamingos\n1\n2\n[^]*\n60$/);
  const pane = await win.evaluate(() => window.__maeve.cur.focused.id);
  await type(`maeve read ${pane} --last --json > last.json; sh -c 'exit 4'\r`);
  await until(() => window.__maeve.cur.focused.marks.last()?.code === 4);
  const said = JSON.parse(fs.readFileSync(path.join(dirs.work, "last.json"), "utf8"));
  assert.equal(said.running, true); // the one that asks is the last
  await type("seq 80\r");
  await until(() => window.__maeve.cur.focused.marks.last()?.output.endsWith("\n80"));
  await win.evaluate(() => window.__maeve.command("prev-prompt"));
  await until(() => { const b = window.__maeve.cur.focused.term.buffer.active; return b.viewportY < b.baseY && /seq 80/.test(b.getLine(b.viewportY).translateToString()); });
  await win.evaluate(() => window.__maeve.command("select-output"));
  assert.match(await win.evaluate(() => window.__maeve.cur.focused.term.getSelection()), /^1\n2\n/);
  await win.evaluate(() => window.__maeve.cur.focused.term.scrollToBottom());
  // light or dark, to a program that asks
  await type("printf '\\e[?996n'; read -rsn9 -t 3 x; printf '%q\\n' \"$x\"\r");
  await waitForText(win, /997;1n/);

  // everywhere
  await win.evaluate(() => window.__maeve.command("search-everywhere"));
  await win.fill(".pal .dlg-input", "seq 80");
  await win.waitForSelector(".pal-item .pal-name.code >> text=seq 80");
  await win.fill(".pal .dlg-input", "flamingos");
  await win.waitForSelector(".pal-item >> text=talk about flamingos");
  await win.screenshot({ path: path.join(dirs.base, "search.png") });
  console.log("screenshot:", path.join(dirs.base, "search.png"));
  await win.click(".pal-item >> text=talk about flamingos");
  await until(() => document.querySelectorAll(".ws-top").length === 2);
  await waitForText(win, /claude.*--resume.*1\s*2\s*3\s*4\s*5\s*6\s*7\s*8\s*-/);

  assert.deepEqual(errors, []);
  await app.close();
});
