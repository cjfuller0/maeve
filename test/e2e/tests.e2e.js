const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

test("tests failing here show in amber until they pass, and give way to a red CI", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const tool = path.join(dirs.base, "pytest");
  const say = (text, code) => fs.writeFileSync(tool, `#!/bin/sh\necho "${text}"\nexit ${code}\n`, { mode: 0o755 });
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(12_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 700));
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const line = ".ws-ci.tests-failed";
  const gone = () => win.waitForFunction((s) => !document.querySelector(s), line);
  say("== 2 failed, 5 passed in 0.31s ==", 1);
  await type(win, `${tool} -q\r`);
  await win.waitForSelector(`${line} >> text="Tests failing locally · 2 · pytest -q"`);
  await win.screenshot({ path: path.join(dirs.base, "tests.png") });
  console.log("screenshot:", path.join(dirs.base, "tests.png"));
  // CI: red goes before amber, anything else beside it
  const ci = (state, at = 0) => win.evaluate(([state, at]) => {
    const { cur } = window.__maeve;
    cur.panes[0].git = { branch: "x", ci: { state, workflow: "CI", detail: "", title: "", url: "", at } };
    cur.ci = cur.panes[0].git.ci;
    window.__maeve.refresh(true);
    return [!!document.querySelector(".tests-failed"), !!document.querySelector(`.ci-${state}`)];
  }, [state, at]);
  assert.deepEqual(await ci("failed"), [false, true]);
  assert.deepEqual(await ci("running"), [true, true]);
  assert.deepEqual(await ci("passed", 1), [true, true], "an older pass says nothing");
  assert.deepEqual(await ci("passed", Date.now() + 1000), [false, true]);
  await ci("passed", 1);
  say("7 passed in 0.31s", 0);
  await type(win, `${tool} -q\r`);
  await gone();
  // an agent's, forgotten from the menu
  await win.evaluate(() => { const a = window.__maeve; a.cur.panes[0].agentRuns = [{ core: "npm test", whole: true, ok: false, count: 3, t: Date.now() + 100 }]; a.refresh(true); });
  await win.waitForSelector(`${line} >> text=Tests failing locally · 3 · npm test`);
  await new Promise((r) => setTimeout(r, 200));
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler("menu:popup"); ipcMain.handle("menu:popup", () => "tests"); });
  await win.click(".ws-row", { button: "right" });
  await gone();
  assert.deepEqual(errors, []);
  await app.close();
});
