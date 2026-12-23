const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("holiday decorations go up, change and come down", { timeout: 50_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(8000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 600));
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const set = (s) => win.evaluate((s) => window.__maeve.changeSettings(s), s);
  const look = () => win.evaluate(() => [document.body.dataset.holiday || null, getComputedStyle(document.querySelector(".main-top"), "::before").backgroundImage.startsWith("url("), document.documentElement.style.getPropertyValue("--chosen")]);
  await set({ holiday: "off" });
  assert.deepEqual(await look(), [null, false, ""]);
  for (const name of ["halloween", "thanksgiving", "christmas", "new-year", "valentines", "easter"]) {
    await set({ holiday: name });
    const [now, up, colour] = await look();
    assert.deepEqual([now, up, /^#/.test(colour)], [name, true, true]);
    assert.equal(await win.locator(".holiday-fall").count(), 1);
    await win.waitForTimeout(name === "christmas" || name === "halloween" ? 4000 : 300);
    await win.screenshot({ path: path.join(dirs.base, `${name}.png`), ...(name === "christmas" || name === "halloween" ? {} : { clip: { x: 0, y: 0, width: 1000, height: 100 } }) });
  }
  console.log("screenshot:", dirs.base);
  // the user's own colour wins, and nothing is in the way of the buttons
  await set({ "selected-colour": "#123456" });
  assert.equal((await look())[2], "#123456");
  await win.click(".side-top .tools button >> nth=1");
  assert.equal(await win.evaluate(() => window.__maeve.allWs().length), 2);
  await set({ holiday: "off", "selected-colour": null });
  assert.deepEqual(await look(), [null, false, ""]);
  assert.equal(await win.locator(".holiday-fall").count(), 0);
  // off from the button, which goes with them, and stays off
  const pick = (id) => app.evaluate(({ ipcMain }, id) => { ipcMain.removeHandler("menu:popup"); ipcMain.handle("menu:popup", () => id); }, id);
  assert.equal(await win.isVisible(".holiday-btn"), false);
  await set({ holiday: "christmas" });
  await pick("easter");
  await win.click(".holiday-btn");
  await win.waitForFunction(() => document.body.dataset.holiday === "easter");
  await pick("off");
  await win.click(".holiday-btn");
  await win.waitForFunction(() => !document.body.dataset.holiday);
  assert.equal(await win.isVisible(".holiday-btn"), false);
  assert.match(fs.readFileSync(path.join(dirs.state, "maeve.conf"), "utf8"), /^holiday = off$/m);
  await set({ holiday: "halloween" });
  await win.evaluate(() => window.__maeve.command("holiday-off"));
  await win.waitForFunction(() => !document.body.dataset.holiday);
  assert.deepEqual(errors, []);
  await app.close();
});
