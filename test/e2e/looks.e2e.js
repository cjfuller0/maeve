const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("sidebar at the top, dropdown, colours, pins, Ghostty's config, keys for vim", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  const conf = path.join(dirs.base, "ghostty.conf");
  fs.writeFileSync(conf, "theme = Dracula\nbackground = #102030\nfont-size = 12\n");
  let { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_STATE_DIR: dirs.state, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve(e ? { code: e.code, err: err.trim() } : out.trim())).stdin.end();
  });
  await win.evaluate(() => window.__maeve.newWorkspace({ name: "two", root: true, select: false }));
  await maeve("workspace", "two", "--color", "red", "--about", "the second one", "--pin");
  assert.match((await maeve("workspace", "two", "--color", "beige")).err, /not a colour/);
  const rows = () => win.evaluate(() => [...document.querySelectorAll(".ws-row")].map((r) => [r.querySelector(".ws-title").textContent, r.style.borderLeftColor || r.style.borderTopColor]));
  assert.deepEqual((await rows())[0], ["two", "rgb(224, 108, 117)"]);
  await maeve("config", "set", "folder-colours", `${dirs.work}: green`);
  await win.waitForFunction(() => document.querySelectorAll(".ws-row")[1].style.borderLeftColor === "rgb(152, 195, 121)");

  await maeve("config", "set", "sidebar-position", "top");
  await win.waitForSelector("body.side-flat");
  const box = await win.evaluate(() => [document.querySelector(".sidebar"), document.querySelector(".main")].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth, innerHeight].map(Math.round); }));
  await win.screenshot({ path: "/tmp/claude-1000/s/053571715261/scratchpad/top.png" });
  assert.ok(box[0][3] < 120 && box[0][2] === box[0][4] && box[1][2] === box[1][4] && box[1][1] + box[1][3] <= box[1][5] + 1, JSON.stringify(box));
  await win.screenshot({ path: path.join(dirs.base, "top.png") });
  await maeve("config", "set", "sidebar-position", "bottom");
  await win.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().top > 200);

  // a shortcut that vim is to have, but only in a full-screen program
  await maeve("config", "set", "full-screen-keys", "Ctrl+PageUp");
  await win.waitForFunction(() => window.__maeve.passKeys.includes("Ctrl+PageUp"));
  await win.evaluate((i) => window.maeve.write(i, "printf '\\033[?1049h'; cat -v\r"), me);
  await win.waitForFunction((i) => window.__maeve.panesById.get(i).fullScreen, me);
  await win.evaluate((i) => window.__maeve.panesById.get(i).focus(), me);
  await win.keyboard.press("Control+PageUp");
  await win.waitForFunction((i) => /\^\[\[5;5~/.test(window.__maeve.panesById.get(i).text()), me);
  if (process.platform !== "darwin") { // F3 is theirs too there
    await win.keyboard.press("F3");
    await win.waitForFunction((i) => /\^\[(OR|\[13~|\[\[C)/.test(window.__maeve.panesById.get(i).text()), me);
  }

  // dropdown
  const bounds = () => app.evaluate(({ BrowserWindow, screen }) => [BrowserWindow.getAllWindows()[0].getBounds(), screen.getPrimaryDisplay().workArea]);
  const [before] = await bounds();
  await maeve("config", "set", "dropdown-hides", "false");
  await maeve("config", "set", "window-style", "dropdown");
  await new Promise((r) => setTimeout(r, 800));
  const [b, a] = await bounds();
  assert.deepEqual([b.x, b.y, b.width], [a.x, a.y, a.width]);
  await maeve("config", "set", "window-style", "normal");
  await new Promise((r) => setTimeout(r, 800));
  assert.equal((await bounds())[0].width, before.width);

  assert.match(await maeve("config", "import-ghostty", conf), /theme = My Ghostty/);
  await app.close();
  ({ app, win } = await launch(dirs));
  await win.waitForFunction(() => window.__maeve?.theme.name === "My Ghostty");
  assert.equal(await win.evaluate(() => window.__maeve.theme.vars["--bg"]), "#102030");
  assert.equal((await rows())[0][0], "two");
  assert.equal(await win.evaluate(() => window.__maeve.allWs()[0].about), "the second one");
  console.log("screenshot:", dirs.base);
  await app.close();
});
