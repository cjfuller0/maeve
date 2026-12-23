const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

test("agents without hooks have a status; muting; own editor, folder, tabs, panes", { timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  dirs.home = path.join(dirs.base, "home");
  const log = path.join(dirs.home, ".codex", "rollout-2026-01-01-01234567-89ab-cdef-0123-456789abcdef.jsonl");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.mkdirSync(path.join(dirs.home, "projects"));
  fs.writeFileSync(path.join(dirs.work, "a file.js"), "1\n");
  fs.writeFileSync(path.join(dirs.work, "app.js"), "1\n");
  const bin = (name, text) => { const f = path.join(dirs.base, name); fs.writeFileSync(f, `#!/bin/bash\n${text}\n`, { mode: 0o755 }); return f; };
  // Codex keeps its conversation's log open
  const codex = bin("codex", `exec 5>>${log}; echo up; sleep 300`);
  const opencode = bin("opencode", "printf '\\n• Working (1s • esc to interrupt)\\n'; sleep 5; clear; sleep 300");
  const say = (type, more = {}) => fs.appendFileSync(log, `${JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type, ...more } })}\n`);
  const { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  const st = (i, v) => win.evaluate(([i, v]) => window.__maeve.allWs()[i].panes[0].status[v]?.value, [i, v]);
  const until = async (fn, what) => { for (let i = 0; i < 80; i++) { if (await fn()) return; await win.waitForTimeout(150); } assert.fail(what); };

  say("task_complete");
  await type(win, `${codex}\r`);
  await until(async () => await st(0, "codex") === "Ready", "ready at first");
  assert.equal(await win.evaluate(() => window.__maeve.notes.length), 0, "what ended before isn't news");
  say("task_started");
  await until(async () => await st(0, "codex") === "Running", "running");
  await win.evaluate(() => window.__maeve.newWorkspace({ name: "other" }));
  say("task_complete", { last_agent_message: "**Fixed** the parser" });
  await until(async () => await st(0, "codex") === "Ready", "ready again");
  await win.waitForFunction(() => window.__maeve.notes.length === 1);
  assert.deepEqual(await win.evaluate(() => { const [n] = window.__maeve.notes; return [n.title, n.body]; }), ["Codex", "Fixed the parser"]);

  // muted: its status goes on, its news doesn't
  await win.evaluate(() => { const a = window.__maeve; a.style(a.allWs()[0], { muted: true }); });
  say("task_started");
  await until(async () => await st(0, "codex") === "Running", "running, muted");
  say("task_complete", { last_agent_message: "again" });
  await until(async () => await st(0, "codex") === "Ready", "ready, muted");
  await win.waitForTimeout(500);
  assert.equal(await win.evaluate(() => window.__maeve.notes.length), 1);
  assert.match(await win.textContent(".ws-row >> nth=0"), /muted/);
  const saved = await win.evaluate(() => window.__maeve.serialize().groups[0].workspaces[0].muted);
  assert.equal(saved, true);

  // another agent, by its screen and its own name
  await waitForText(win, /\$ /);
  await type(win, `${opencode}\r`);
  await until(async () => await st(1, "other") === "Running", "opencode running");
  await win.evaluate(() => { const a = window.__maeve; a.changeSettings({ "notify-when-finished": false }); });
  await until(async () => await st(1, "other") === "Ready", "opencode ready");
  await win.waitForTimeout(5500);
  assert.equal(await win.evaluate(() => window.__maeve.notes.length), 1, "only when one needs you");
  assert.equal(await win.evaluate(() => { const a = window.__maeve; return a.agentName(a.allWs()[1].panes[0]); }), "OpenCode");

  // new workspaces in a folder of the user's; the menu has every command
  await win.evaluate(() => window.__maeve.changeSettings({ "new-workspace-folder": "~/projects", "open-files-in": `sh -c 'echo "$1" > "$HOME/opened"' x {file}:{line}` }));
  await win.evaluate(() => window.__maeve.newWorkspace());
  await win.waitForFunction((d) => window.__maeve.cur.focused.cwd() === d, path.join(dirs.home, "projects"));
  await win.evaluate((f) => window.__maeve.openPath(f, 4, window.__maeve.cur), path.join(dirs.work, "a file.js"));
  await until(() => fs.existsSync(path.join(dirs.home, "opened")), "own editor");
  assert.equal(fs.readFileSync(path.join(dirs.home, "opened"), "utf8").trim(), `${path.join(dirs.work, "a file.js")}:4`);
  await win.evaluate(() => window.__maeve.changeSettings({ "open-files-in": "less" }));
  await win.evaluate((f) => window.__maeve.openPath(f, 0, window.__maeve.cur), path.join(dirs.work, "app.js"));
  await win.waitForFunction(() => window.__maeve.cur.tabs.length === 2);
  const missing = await app.evaluate(({ Menu }) => {
    const all = (m) => m.items.flatMap((i) => (i.submenu ? all(i.submenu) : [i]));
    return all(Menu.getApplicationMenu()).filter((i) => i.accelerator === (process.platform === "darwin" ? "Cmd+Alt+U" : "Ctrl+Shift+Alt+U")).length;
  });
  assert.equal(missing, 1);

  // a terminal that takes the focus late doesn't get what is typed in a dialog
  const late = await win.evaluate(async () => {
    const w = window.__maeve.cur;
    w.showTab(w.tab);
    w.renameTab();
    await new Promise((r) => setTimeout(r, 200));
    const typed = document.activeElement.className;
    document.querySelector(".dlg-back button").click();
    return [typed, w.focused.hasFocus()];
  });
  assert.deepEqual(late, ["dlg-input", true]);

  // tabs with a name and colour, kept; panes in turn
  await win.dblclick(".tab.on .tab-name");
  await win.fill(".dlg-input", "server");
  await win.press(".dlg-input", "Enter");
  await win.waitForFunction(() => document.querySelector(".tab.on .tab-name")?.textContent === "server", null, { timeout: 10_000 }).catch(async () => {
    assert.fail(await win.evaluate(() => JSON.stringify([document.querySelector(".tabs")?.textContent, !!document.querySelector(".dlg"), document.activeElement.className, window.__maeve.cur.tabs.map((t) => t.name), window.__maeve.cur.panes.map((p) => p.text(6))])));
  });
  await win.evaluate(() => { const w = window.__maeve.cur; w.tab.color = "red"; w._tabKey = null; w.drawTabs(); });
  const tabs = await win.evaluate(() => window.__maeve.cur.serialize().tabs[1]);
  assert.deepEqual([tabs.name, tabs.color], ["server", "red"]);
  await win.evaluate(() => { const w = window.__maeve.cur; w.split("h"); });
  await win.waitForTimeout(200);
  const focused = () => win.evaluate(() => { const w = window.__maeve.cur; return w.panes.indexOf(w.focused); });
  const a = await focused();
  await win.evaluate(() => window.__maeve.command("next-pane"));
  assert.notEqual(await focused(), a);
  await win.evaluate(() => window.__maeve.command("prev-pane"));
  assert.equal(await focused(), a);
  await win.screenshot({ path: path.join(dirs.base, "agents.png") });
  console.log("screenshot:", path.join(dirs.base, "agents.png"));
  await app.close();
});
