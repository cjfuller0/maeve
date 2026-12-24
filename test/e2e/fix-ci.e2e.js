const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("an agent is sent what failed in CI", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: dirs.work, encoding: "utf8" }).trim();
  const bin = path.join(dirs.base, "bin"), told = path.join(dirs.base, "told"), slow = path.join(dirs.base, "slow");
  fs.mkdirSync(bin); fs.mkdirSync(path.join(dirs.work, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dirs.work, ".github", "workflows", "ci.yml"), "name: CI\n");
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "0");
  git("checkout", "-q", "-b", "topic"); fs.writeFileSync(path.join(dirs.work, "a.js"), "1\n"); git("add", "."); git("commit", "-qm", "1");
  const run = { databaseId: 7, workflowName: "CI", status: "completed", conclusion: "failure", headSha: git("rev-parse", "HEAD"), headBranch: "topic", event: "push", url: "https://github.com/o/r/actions/runs/7", createdAt: "2026-01-02" };
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh
case "$*" in
  "run list"*) echo '${JSON.stringify([run])}';;
  *--log-failed) while [ -e '${slow}' ]; do sleep 0.1; done; printf 'mac\\tTest\\t2026-01-02T03:04:05Z not ok 3 - the cart adds up\\n';;
  "run view"*) echo '{"jobs":[{"databaseId":9,"name":"mac","status":"completed","conclusion":"failure","steps":[{"name":"Test","status":"completed","conclusion":"failure"}]}]}';;
  *) exit 1;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash\necho ready; while IFS= read -r l; do echo "$l" >> '${told}'; done\n`, { mode: 0o755 });
  fs.writeFileSync(slow, "");
  const { app, win } = await launch(dirs, { PATH: `${bin}:${process.env.PATH}`, MAEVE_CLAUDE_HOOKS: "0" });
  win.setDefaultTimeout(20_000);
  const heard = async (n) => { const count = () => (fs.existsSync(told) ? fs.readFileSync(told, "utf8").split("the cart adds up").length - 1 : 0); for (let i = 0; i < 80 && count() < n; i++) await new Promise((r) => setTimeout(r, 100)); return count(); };
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
    await waitForText(win, /\$ /);
    await win.evaluate((c) => window.maeve.write(window.__maeve.cur.panes[0].id, `${c}\r`), path.join(bin, "claude"));
    await win.waitForFunction(() => window.__maeve.cur.panes[0].vendors.includes("claude") && window.__maeve.cur.ci?.state === "failed");
    await win.evaluate(() => window.__maeve.command("ready-to-land"));
    await win.waitForSelector(".ld-row.failing >> text=CI failed: mac › Test");
    await win.click(".ld-row >> text=Ask to Fix");
    await win.waitForSelector(".ld-op >> text=Reading CI's log");
    await win.screenshot({ path: path.join(dirs.base, "fix-ci.png") });
    console.log("screenshot:", path.join(dirs.base, "fix-ci.png"));
    // not twice at once
    await assert.rejects(win.evaluate(() => { const a = window.__maeve; return a.fixCI(a.cur, a.cur.panes[0]); }), /being read already/);
    fs.rmSync(slow);
    assert.equal(await heard(1), 1);
    await win.waitForSelector(".rv-sum >> text=Sent it to Claude");
    const text = fs.readFileSync(told, "utf8");
    assert.match(text, new RegExp(`CI failed for commit ${run.headSha.slice(0, 7)}`));
    assert.match(text, /== CI › mac › Test\n.*gh run view --repo o\/r --job 9 --log-failed/);

    // from the workspace's menu, unless the agent started on something else meanwhile
    await win.waitForFunction(() => window.__maeve.readyAgent(window.__maeve.cur));
    fs.writeFileSync(slow, "");
    const late = win.evaluate(() => { const a = window.__maeve; return a.fixCI(a.cur, a.readyAgent(a.cur)).then(() => "sent", (e) => e.message); });
    await win.evaluate(() => { const p = window.__maeve.cur.panes[0]; p.status.claude = { value: "Running", color: "green", icon: "spinner", priority: 100, owner: "claude" }; });
    fs.rmSync(slow);
    assert.match(await late, /no longer ready/);
    assert.equal(await heard(1), 1);

    // a commit after that one: its CI says nothing about it
    await win.evaluate(() => { delete window.__maeve.cur.panes[0].status.claude; });
    git("commit", "-q", "--allow-empty", "-m", "2");
    await win.waitForSelector(".ld-row.ready");
    assert.equal(await win.locator("text=Ask to Fix").count(), 0);
  } finally {
    await app.close();
  }
});
