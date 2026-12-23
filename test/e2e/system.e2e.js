const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, type } = require("./harness");

test("system monitor: CPU always, GPU while a local model runs, off by setting", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  // a stand-in for a model server: only its name matters
  const fake = path.join(dirs.base, "llama-server");
  fs.writeFileSync(fake, "#!/bin/sh\necho serving\nsleep 60\n", { mode: 0o755 });
  const { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 800));
  const until = (fn) => win.waitForFunction(fn, null, { timeout: 15_000 });
  await until(() => /CPU.*\d+%.*RAM.*GB/.test(document.querySelector(".sys").textContent));
  assert.equal(await win.evaluate(() => document.querySelector(".sys").nextElementSibling.className), "usage");

  // the GPU as well, where there is one that can be read (not on a CI machine)
  const readable = await app.evaluate(async () => { const { sysfsGpus } = process.mainModule.require("./system"); return process.platform === "linux" && sysfsGpus().length > 0; }).catch(() => false);
  if (readable) await until(() => /GPU.*\d+%/.test(document.querySelector(".sys-gpu")?.textContent || ""));
  await win.evaluate(() => window.__maeve.changeSettings({ "show-gpu": "auto" }));
  await until(() => !document.querySelector(".sys-gpu"));

  await type(win, `${fake}\r`);
  await until(() => /GPU.*llama\.cpp/.test(document.querySelector(".sys-gpu")?.textContent || ""));
  await new Promise((r) => setTimeout(r, 6000));
  await win.screenshot({ path: path.join(dirs.base, "system.png") });
  console.log("screenshot:", path.join(dirs.base, "system.png"));

  await win.evaluate(() => window.__maeve.changeSettings({ "show-gpu": "never" }));
  await until(() => !document.querySelector(".sys-gpu"));
  await win.evaluate(() => window.__maeve.changeSettings({ "show-system": false }));
  await until(() => document.querySelector(".sys").offsetHeight === 0);
  await type(win, "\x03");
  await app.close();
});
