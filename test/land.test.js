const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { look, land } = require("../src/main/land");
const { verdict, inOrder, resolveMessage } = require("../src/shared/land");

for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" })) process.env[k] = v;

/** main, with worktrees a and b that change the same line, and c that changes another file. */
function repo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-")));
  const dir = path.join(base, "app");
  fs.mkdirSync(dir);
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const write = (d, f, s) => fs.writeFileSync(path.join(d, f), s);
  git(dir, "init", "-q", "-b", "main");
  write(dir, "é one.txt", "1\n"); write(dir, "two.txt", "2\n");
  git(dir, "add", "."); git(dir, "commit", "-qm", "0");
  const at = {};
  for (const [b, f] of [["a", "é one.txt"], ["b", "é one.txt"], ["c", "two.txt"]]) {
    at[b] = path.join(base, b);
    git(dir, "worktree", "add", "-q", "-b", b, at[b]);
    write(at[b], f, `${b}\n`);
    git(at[b], "commit", "-qam", b);
  }
  return { dir, at, git, write };
}

test("land: how branches stand to main and to each other", async () => {
  const { dir, at, write } = repo();
  write(at.c, "new.txt", "x");
  const [main, a, b, c, none] = await look([dir, at.a, at.b, at.c, os.tmpdir()]);
  assert.equal(main, null);
  assert.equal(none, null);
  assert.deepEqual([a.branch, a.base, a.ahead, a.behind, a.dirty, a.added, a.removed, a.conflicts], ["a", "main", 1, 0, 0, 1, 1, []]);
  assert.deepEqual(a.clashes, [{ i: 2, branch: "b", files: ["é one.txt"] }]);
  assert.deepEqual(b.clashes.map((x) => x.i), [1]);
  assert.deepEqual([c.dirty, c.clashes], [1, []]);
});

test("land: merges into main where it is open, and what is left then conflicts", async () => {
  const { dir, at, git, write } = repo();
  const [a] = await look([at.a]);
  write(dir, "two.txt", "mine\n");
  await assert.rejects(land(at.a, a), /changes that aren't committed/);
  assert.equal(fs.readFileSync(path.join(dir, "two.txt"), "utf8"), "mine\n");
  git(dir, "checkout", "-q", "two.txt");
  assert.deepEqual(await land(at.a, a), { base: "main", branch: "a" });
  assert.equal(fs.readFileSync(path.join(dir, "é one.txt"), "utf8"), "a\n");
  assert.equal(git(dir, "log", "-1", "--format=%s"), "Merge branch 'a'");
  await assert.rejects(land(at.a, a), /have another look/);
  const [after, b] = await look([at.a, at.b]);
  assert.equal(after.ahead, 0);
  assert.deepEqual(b.conflicts, ["é one.txt"]);
  await assert.rejects(land(at.b, b), /conflicts with main/);
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("land: without main open anywhere, and not what changed since it was shown", async () => {
  const { dir, at, git, write } = repo();
  git(dir, "checkout", "-q", "--detach");
  const [c] = await look([at.c]);
  write(at.c, "two.txt", "c2\n");
  await assert.rejects(land(at.c, c), /not everything there is committed/);
  git(at.c, "commit", "-qam", "c2");
  await assert.rejects(land(at.c, c), /have another look/);
  await land(at.c, (await look([at.c]))[0]);
  assert.equal(git(dir, "show", "main:two.txt"), "c2");
  assert.equal(git(dir, "rev-list", "--count", "--merges", "main"), "1");
});

const B = { id: "x", repo: "r", branch: "x", base: "main", head: "h1", ahead: 1, dirty: 0, conflicts: [], clashes: [], agents: ["idle"], ci: null, tests: null, added: 1, removed: 0 };

test("verdict: the first thing in the way", () => {
  const is = (more) => verdict({ ...B, ...more }).state;
  assert.equal(is({}), "ready");
  assert.equal(is({ agents: ["idle", "working"] }), "working");
  assert.equal(is({ agents: ["working", "needs-input"] }), "waiting");
  assert.equal(is({ conflicts: ["a"], dirty: 1 }), "conflict");
  assert.equal(is({ tests: "npm test", dirty: 1 }), "failing");
  assert.equal(is({ dirty: 2 }), "uncommitted");
  assert.equal(is({ ahead: 0 }), "empty");
  assert.equal(is({ ci: { state: "failed", sha: "h1" } }), "failing");
  assert.equal(is({ ci: { state: "failed", sha: "older" } }), "ready");
  assert.equal(is({ ci: { state: "running", sha: "h1" } }), "checking");
  assert.match(verdict({ ...B, ci: { state: "passed", sha: "h1" } }).text, /CI passed/);
  assert.match(verdict({ ...B, ci: { state: "passed", sha: "older" } }).text, /no CI for this commit/);
});

test("inOrder: ready first, the ones in nobody's way before the others", () => {
  const list = inOrder([
    { ...B, id: "busy", branch: "busy", agents: ["working"] },
    { ...B, id: "p", branch: "p", clashes: [{ id: "q" }] },
    { ...B, id: "q", branch: "q", added: 9, clashes: [{ id: "p" }] },
    { ...B, id: "big", branch: "big", added: 500 },
  ]);
  assert.deepEqual(list.map((b) => b.branch), ["big", "p", "q", "busy"]);
  assert.match(resolveMessage({ base: "main", conflicts: ["a", "b"] }), /a, b conflict\. Please merge main/);
});
