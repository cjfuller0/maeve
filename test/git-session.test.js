const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { gitInfo, PRCache, prLabel } = require("../src/main/git");
const { CICache } = require("../src/main/ci");
const session = require("../src/main/session");

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-")));
const put = (f, text, mode) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, { mode });
};

test("git: the branch, from a subfolder, a worktree and a detached HEAD", () => {
  const d = temp();
  put(path.join(d, "repo/.git/HEAD"), "ref: refs/heads/feature/x\n");
  fs.mkdirSync(path.join(d, "repo/src/deep"), { recursive: true });
  assert.deepEqual(gitInfo(path.join(d, "repo/src/deep")), { branch: "feature/x", root: path.join(d, "repo") });
  put(path.join(d, "repo/.git/worktrees/w/HEAD"), "0123456789abcdef\n");
  put(path.join(d, "tree/.git"), `gitdir: ${path.join(d, "repo/.git/worktrees/w")}\n`);
  assert.deepEqual(gitInfo(path.join(d, "tree")), { branch: "01234567", root: path.join(d, "tree") });
  put(path.join(d, "broken/.git"), "gitdir: /nowhere\n");
  assert.equal(gitInfo(path.join(d, "broken")), null);
});

test("pull request labels", () => {
  assert.equal(prLabel({ number: 7, state: "OPEN" }), "#7 open");
  assert.equal(prLabel({ number: 7, state: "OPEN", isDraft: true }), "#7 draft");
  assert.equal(prLabel(null), null);
});

test("pull requests and CI are looked up with gh, in the repository", async () => {
  const d = temp();
  const gh = path.join(d, "gh");
  put(gh, `#!/bin/sh
echo "$PWD: $*" >> "${d}/calls"
case "$1 $2" in
  "pr view") echo '{"number":3,"state":"MERGED","isDraft":false}';;
  "run list") echo '[{"databaseId":9,"workflowName":"CI","status":"completed","conclusion":"failure","headSha":"abcdef123","event":"push","url":"u","createdAt":"2026-01-01"}]';;
  "run view") echo '{"jobs":[{"name":"test","status":"completed","conclusion":"failure","steps":[{"name":"Unit tests","status":"completed","conclusion":"failure"}]}]}';;
esac
`, 0o755);
  put(path.join(d, ".github/workflows/ci.yml"), "name: CI\n");
  const got = (Cache, ...args) => new Promise((resolve) => {
    const c = new Cache(gh, () => resolve(c.get(...args)));
    assert.equal(c.get(...args), null);
  });
  assert.equal(prLabel(await got(PRCache, d, "topic")), "#3 merged");
  assert.equal((await got(CICache, d, "topic")).detail, "test › Unit tests");
  assert.deepEqual(fs.readFileSync(path.join(d, "calls"), "utf8").trim().split("\n").map((l) => l.split(" ").slice(0, 4).join(" ")),
    [`${d}: pr view --json`, `${d}: run list --branch=topic`, `${d}: run list --commit=abcdef123`, `${d}: run view 9`]);
  assert.equal(new PRCache(gh, () => assert.fail("looked up")).get(d, "main"), null);
  assert.equal(new CICache(null, () => assert.fail("looked up")).get(d, "main"), null);
});

test("sessions: saved whole, corrupt or empty ones ignored, panes told how to restore", () => {
  const f = path.join(temp(), "new", "session.json");
  const load = () => session.load(f, { importLegacy: false });
  assert.equal(load(), null);
  const pane = (id, claude = null) => ({ id, cwd: "/", claude });
  const data = { groups: [{ workspaces: [{ layout: { split: "h", a: pane("aaaaaaaaaaaa", "6db70d41-1e98-497a"), b: pane("bbbbbbbbbbbb") } }] }] };
  session.save(f, data);
  assert.deepEqual(load(), data);
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ["session.json"]);
  const { a, b } = session.withRestoreCommands(load(), { home: temp() }).groups[0].workspaces[0].layout;
  assert.equal(a.run, "claude");
  assert.equal(b.run, undefined);
  fs.writeFileSync(f, '{"groups": [');
  assert.equal(load(), null);
  session.save(f, { groups: [{ workspaces: [] }] });
  assert.equal(load(), null);
});
