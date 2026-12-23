const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, screenText, waitForText, type } = require("./harness");

test("programs outlive Maeve, and are back with their screen and news", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  let { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  const id = await win.evaluate(() => window.__maeve.cur.focused.id);
  await type(win, "maeve set-status build Building; echo before-quit; for i in $(seq 1 400); do echo tick-$i; sleep 0.1; done\r");
  await waitForText(win, /tick-3/);
  await win.waitForFunction(() => window.__maeve.cur.focused.status.build);
  await app.close();

  // a Claude hook with nobody listening
  const hook = (ev) => execFileSync(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), "claude-hook",
    "--surface", id, "--socket", path.join(dirs.run, "maeve.sock")], { input: JSON.stringify(ev) });
  hook({ hook_event_name: "Notification", message: "May I run rm?" });
  assert.ok(fs.existsSync(path.join(dirs.run, "missed.jsonl")));

  ({ app, win } = await launch(dirs));
  await waitForText(win, /tick-\d\d/);
  await win.waitForFunction(() => window.__maeve.notes.some((n) => n.body === "May I run rm?"));
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.id), id);
  assert.equal(await win.evaluate(() => window.__maeve.cur.focused.status.build?.value), "Building");
  const all = await win.evaluate(() => {
    const b = window.__maeve.cur.focused.term.buffer.active;
    return Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).join("\n");
  });
  assert.match(all, /before-quit[\s\S]*tick-1\n/, "the scrollback too");
  const n = +(await screenText(win)).match(/tick-(\d+)\s*$/)[1];
  await waitForText(win, new RegExp(`tick-${n + 5}\\b`)); // and it is still going
  assert.equal(fs.existsSync(path.join(dirs.run, "missed.jsonl")), false);
  await app.close();

  // the saved layout is gone: what still runs isn't
  fs.rmSync(path.join(dirs.state, "session.json"));
  ({ app, win } = await launch(dirs));
  await waitForText(win, /tick-\d+/);

  // with keep-running off, quitting ends it all
  await win.evaluate(() => window.maeve.setSettings({ "keep-running": false }));
  await app.close();
  for (let i = 0; i < 60 && fs.readdirSync(path.join(dirs.run, "terminals")).length; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(fs.readdirSync(path.join(dirs.run, "terminals")), []);
});
