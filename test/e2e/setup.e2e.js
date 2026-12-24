const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("a new worktree is set up, once its command is allowed", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  const at = (...p) => path.join(...p);
  const put = (f, s) => { fs.mkdirSync(path.dirname(at(dirs.work, f)), { recursive: true }); fs.writeFileSync(at(dirs.work, f), s); };
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: dirs.work });
  git("init", "-q", "-b", "main");
  put(".gitignore", ".env\ninstalled\n");
  put(".maeve/setup", "cat .env > installed; it='done'; echo $it >> installed\n");
  git("add", "."); git("commit", "-qm", "1");
  put(".env", "KEY=1\n");
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(12_000);
  try {
    await waitForText(win, /\$ /);
    const me = await win.evaluate(() => window.__maeve.cur.focused.id);
    const maeve = (...args) => new Promise((resolve) => {
      execFile(process.execPath, [at(__dirname, "..", "..", "src", "cli", "maeve.js"), ...args],
        { cwd: dirs.work, env: { ...process.env, MAEVE_STATE_DIR: dirs.state, MAEVE_SOCKET: at(dirs.run, "maeve.sock"), MAEVE_SURFACE: me } },
        (e, out, err) => resolve({ out: out.trim(), err: err.trim() })).stdin.end();
    });
    const tree = (b) => `${dirs.work}.worktrees/${b}`;
    const until = async (f) => { for (let i = 0; i < 100 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 100)); return fs.readFileSync(f, "utf8"); };

    // from a script: nothing runs that wasn't allowed, and no dialog comes up
    assert.match((await maeve("worktree", "a", "--background")).err, /Not set up: `sh \.maeve\/setup` has to be allowed/);
    assert.equal(fs.readFileSync(at(tree("a"), ".env"), "utf8"), "KEY=1\n");
    assert.equal(await win.locator(".dlg").count(), 0);

    // by hand: it asks, with the script in view
    win.evaluate(() => window.__maeve.command("new-worktree")).catch(() => {});
    await win.fill(".dlg-input", "b");
    await win.keyboard.press("Enter");
    await win.waitForSelector(".dlg-text >> text=cat .env > installed");
    await win.screenshot({ path: at(dirs.base, "setup.png") });
    console.log("screenshot:", at(dirs.base, "setup.png"));
    assert.ok(!fs.existsSync(at(tree("a"), "installed")) && !fs.existsSync(at(tree("b"), "installed")));
    await win.click(".dlg button >> text=Allow");
    assert.equal(await until(at(tree("b"), "installed")), "KEY=1\ndone\n");
    await win.waitForFunction(() => window.__maeve.cur.tabs.length === 1); // its tab is gone

    // from now on without asking
    assert.equal((await maeve("worktree", "c", "--background")).err, tree("c"));
    assert.match(await until(at(tree("c"), "installed")), /KEY=1/);

    // one that fails says so, and its tab stays
    await win.evaluate(async (d) => { const { ok } = await window.maeve.worktreeSetup(d, null); await window.maeve.allowSetup(ok.key, ok, "echo it\\'s broken; false"); }, dirs.work);
    await maeve("worktree", "d", "--background");
    await win.waitForFunction(() => { const ws = window.__maeve.allWs().find((w) => w.displayName() === "d"); return ws.tabs.length === 2 && ws.tabs[1].name === "Setup"; });
    await win.waitForFunction(() => window.__maeve.notes.some((n) => /It failed/.test(JSON.stringify([n.title, n.body, n.text]))));
  } finally {
    await app.close();
  }
});
