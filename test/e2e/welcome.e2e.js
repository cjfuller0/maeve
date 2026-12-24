const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs } = require("./harness");

test("the first screen starts two agents, each on a branch of its own", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: dirs.work });
  const bin = path.join(dirs.base, "bin"), home = path.join(dirs.base, "home");
  fs.mkdirSync(bin); fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  const agent = (n, status) => fs.writeFileSync(path.join(bin, n), `#!/bin/bash\ncase "$*" in "auth status"|"login status") echo '${status}'; exit;; esac\necho "${n} is here"; while read -r l; do :; done\n`, { mode: 0o755 });
  agent("claude", '{"loggedIn": true}'); agent("codex", "Logged in");
  fs.writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({ tokens: {}, last_refresh: "2020-01-01T00:00:00Z" }));
  const env = { MAEVE_WELCOME: "1", MAEVE_CLAUDE_HOOKS: "0", PATH: `${bin}:${process.env.PATH}` };
  const { app, win } = await launch({ ...dirs, home }, env);
  win.setDefaultTimeout(12_000);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
    await win.waitForSelector(".wc >> text=isn't a git repository");
    await win.waitForSelector(".wc-state.warn >> text=has probably expired");
    assert.deepEqual(await win.$$eval(".wc input", (all) => all.map((i) => i.checked)), [true, false], "one that isn't signed in isn't chosen");
    // choosing a project
    git("init", "-q", "-b", "main"); git("commit", "-q", "--allow-empty", "-m", "1");
    await app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] }); }, dirs.work);
    await win.click(".wc button >> text=Choose");
    await win.waitForSelector(".wc >> text=It works in the project's folder");
    await win.click(".wc-agent:has-text('Codex') input");
    await win.waitForSelector(".wc >> text=Each gets a branch");
    await win.screenshot({ path: path.join(dirs.base, "welcome.png") });
    console.log("screenshot:", path.join(dirs.base, "welcome.png"));
    await win.click(".wc button >> text=Start 2 Agents");
    await win.waitForFunction(() => /claude is here/.test(window.__maeve.cur.panes[0].text()) && window.__maeve.allWs().some((w) => /codex is here/.test(w.panes[0].text())));
    assert.equal(await win.locator(".wc").count(), 0);
    assert.ok(fs.existsSync(`${dirs.work}.worktrees/claude-1`) && fs.existsSync(`${dirs.work}.worktrees/codex-1`));
    await win.waitForFunction(() => window.__maeve.allWs().filter((w) => /-1$/.test(w.branch || "")).length === 2);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
  // only the first time
  const again = await launch({ ...dirs, home }, env);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await again.win.locator(".wc").count(), 0);
  await again.app.close();
});
