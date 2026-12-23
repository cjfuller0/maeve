const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("text and commands are back after a reboot; keyboard selection; sleeping agents; more browser commands", { timeout: 150_000 }, async () => {
  const dirs = tempDirs();
  fs.mkdirSync(path.join(dirs.base, "bin"));
  // stands in for Claude Code: its hooks' news, then it waits
  fs.writeFileSync(path.join(dirs.base, "bin", "claude"), '#!/usr/bin/env bash\necho "claude ran: $*"\nexec -a claude sleep 500\n', { mode: 0o755 });
  const PATH = `${path.join(dirs.base, "bin")}:${process.env.PATH}`;
  let { app, win } = await launch(dirs, { PATH, MAEVE_CLAUDE_HOOKS: "0" });
  await waitForText(win, /\$ /);
  const me = await win.evaluate(() => window.__maeve.cur.focused.id);
  const maeve = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
      { cwd: dirs.work, env: { ...process.env, MAEVE_STATE_DIR: dirs.state, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
      (e, out, err) => resolve(e ? { code: e.code, err: err.trim() } : out.trim())).stdin.end();
  });
  const say = (s) => win.evaluate(([i, t]) => window.maeve.write(i, t), [me, s]);
  const see = (re) => win.waitForFunction(([i, r]) => new RegExp(r, "m").test(window.__maeve.panesById.get(i).text(500)), [me, re.source]);

  await say(`export PATH="${PATH}"; clear; echo one two-three four; seq 200 204\r`);
  await see(/^204$/);
  // keyboard: up to the line of words, take two of them
  await win.evaluate(() => { window.copied = null; navigator.clipboard.writeText = async (t) => { window.copied = t; }; window.__maeve.cur.focused.focus(); window.__maeve.command("copy-mode"); });
  for (const k of ["g", "0", ..."jjjjjjjj"]) await win.keyboard.press(k);
  await win.evaluate(() => 0);
  const at = await win.evaluate((i) => { const p = window.__maeve.panesById.get(i); const b = p.term.buffer.active; for (let y = 0; y < b.length; y++) if (b.getLine(y).translateToString(true) === "one two-three four") return y; return -1; }, me);
  await win.keyboard.press("g");
  for (let i = 0; i < at; i++) await win.keyboard.press("j");
  for (const k of ["0", "w", "v", "e", "e", "e", "y"]) await win.keyboard.press(k);
  assert.equal(await win.evaluate(() => window.copied), "two-three");
  assert.equal(await win.evaluate(() => document.querySelector(".cp-at")), null);
  // find, then go on from there
  await win.evaluate(() => { window.copied = null; window.__maeve.command("copy-mode"); });
  await win.keyboard.press("/");
  await win.keyboard.type("three four");
  for (const k of ["Enter", "v", "e", "y"]) await win.keyboard.press(k);
  assert.equal(await win.evaluate(() => window.copied), "three");

  // asleep, and awake again
  await say("claude\r");
  await win.waitForFunction((i) => window.__maeve.panesById.get(i).vendors.includes("claude"), me);
  await win.evaluate((i) => { const p = window.__maeve.panesById.get(i); p.claude = "0b0b0b0b-1111-4222-8333-444444444444"; p.status.claude = { value: "Ready", color: "blue" }; return p.sleep(); }, me);
  await win.waitForSelector(".asleep");
  await win.waitForFunction((i) => !window.__maeve.panesById.get(i).vendors.length, me, { timeout: 10_000 });
  await win.click(".asleep");
  await see(/^claude ran: --resume 0b0b0b0b-1111-4222-8333-444444444444$/);
  await win.evaluate((i) => { window.__maeve.panesById.get(i).claude = null; }, me);
  await say("\x03");

  // the page
  const page = "<title>P</title><button ondblclick=\"document.title='twice'\">B</button><input id=i value=v disabled><p id=h onmouseover=\"this.textContent='over'\">h</p><button id=c onclick=\"document.title=confirm('Sure?')\">C</button><script>fetch('/api?x=1')</script>";
  const server = http.createServer((q, r) => { r.setHeader("set-cookie", "sid=secret; HttpOnly"); r.end(page); }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  await maeve("browser", "open", `localhost:${server.address().port}`);
  assert.match(await maeve("browser", "wait", "h"), /found/);
  assert.equal(await maeve("browser", "get", "value", "#i"), "v");
  assert.equal(await maeve("browser", "is", "enabled", "#i"), "false");
  assert.equal(await maeve("browser", "is", "visible", "#h"), "true");
  assert.equal(await maeve("browser", "get", "count", "button"), "2");
  await maeve("browser", "hover", "#h");
  assert.equal(await maeve("browser", "get", "text", "#h"), "over");
  await maeve("browser", "dblclick", "button");
  assert.equal(await maeve("browser", "get", "title"), "twice");
  await maeve("browser", "click", "#c");
  assert.equal(await maeve("browser", "get", "title"), "false");
  await maeve("browser", "dialog", "accept");
  await maeve("browser", "click", "#c");
  assert.equal(await maeve("browser", "get", "title"), "true");
  assert.equal(await maeve("browser", "dialog"), "confirm: Sure?");
  const cookies = await maeve("browser", "cookies");
  assert.match(cookies, /^sid {2}localhost {2}httpOnly$/);
  await maeve("browser", "reload");
  assert.match(await maeve("browser", "network", "/api"), /^200 GET \w+ \d+ms http:\/\/localhost:\d+\/api\?x=1$/);
  server.close();

  // the computer restarts: every program is gone
  await maeve("resume", "set", "echo", "started again");
  await win.waitForTimeout(700);
  await app.close();
  for (const f of fs.readdirSync(path.join(dirs.run, "terminals"))) if (f.endsWith(".sock")) try { process.kill(parseInt(f, 10), "SIGKILL"); } catch { /* gone */ }
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(fs.statSync(path.join(dirs.state, "screens", me)).mode & 0o777, 0o600);
  ({ app, win } = await launch(dirs, { PATH, MAEVE_CLAUDE_HOOKS: "0" }));
  await see(/^one two-three four$/);
  await see(/before the restart/);
  await see(/^started again$/);
  await win.evaluate((i) => window.maeve.write(i, "exit\r"), me);
  await app.waitForEvent("close").catch(() => {});
});
