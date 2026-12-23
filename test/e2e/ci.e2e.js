const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

test("CI of the repository an agent went to, though its terminal is elsewhere", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const put = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode }); };
  const repo = path.join(dirs.base, "repo");
  put(path.join(repo, ".git", "HEAD"), "ref: refs/heads/topic\n");
  put(path.join(repo, ".github", "workflows", "ci.yml"), "name: CI\n");
  // a gh that knows of a passed run on the branch, and the same commit failing on main
  const run = (id, headBranch, status, conclusion) => ({ databaseId: id, workflowName: "CI", status, conclusion, headSha: "abcdef1234", headBranch, event: "push", url: `https://example.com/${id}`, createdAt: `2026-01-0${id}` });
  put(path.join(dirs.base, "bin", "gh"), `#!/bin/sh
case "$*" in
  *--branch=topic*) echo '${JSON.stringify([run(1, "topic", "completed", "success")])}';;
  *--commit=*) echo '${JSON.stringify([run(1, "topic", "completed", "success"), run(2, "main", "in_progress", "")])}';;
  "run view 2 "*) echo '{"jobs":[{"name":"mac","status":"completed","conclusion":"failure","steps":[]},{"name":"linux","status":"in_progress","conclusion":"","steps":[]}]}';;
  *) exit 1;;
esac
`, 0o755);
  put(path.join(dirs.base, "bin", "claude"), "#!/bin/bash\necho ready; while read -r l; do :; done\n", 0o755);
  const had = process.env.PATH;
  process.env.PATH = `${path.join(dirs.base, "bin")}:${had}`;
  const { app, win } = await launch(dirs).finally(() => (process.env.PATH = had));
  win.setDefaultTimeout(20_000);
  await waitForText(win, /\$ /);
  await type(win, `${path.join(dirs.base, "bin", "claude")}\r`);
  await waitForText(win, /ready/);
  await win.waitForFunction(() => window.__maeve.cur.panes[0].vendors.includes("claude"));
  assert.equal(await win.locator(".ws-ci").count(), 0);
  const hook = (cwd) => win.evaluate((cwd) => window.__maeve.onMessage({ cmd: "claude-session", surface: window.__maeve.cur.panes[0].id, session_id: "12345678-1234-1234-1234-123456789abc", cwd }), cwd);
  await hook(repo);
  await win.waitForSelector(".ws-ci.ci-failed >> text=CI failed · on main · mac · 1 still going");
  assert.equal(await win.evaluate(() => window.__maeve.cur.branch), "topic");
  // a visit to a folder that is in no repository changes nothing
  await hook(dirs.base);
  await new Promise((r) => setTimeout(r, 7000));
  assert.equal(await win.locator(".ws-ci.ci-failed").count(), 1);
  await win.screenshot({ path: path.join(dirs.base, "ci.png") });
  console.log("screenshot:", path.join(dirs.base, "ci.png"));
  await app.close();
});
