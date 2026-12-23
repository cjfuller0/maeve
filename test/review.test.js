const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { changes, commit, history, shown, sync, discard, worktree, customCommands } = require("../src/main/review");
const { parseDiff, reviewMessage } = require("../src/shared/diff");

function repo() {
  const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-"))), "app");
  fs.mkdirSync(dir);
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git("init", "-q", "-b", "main");
  return { dir, git, write: (f, s) => fs.writeFileSync(path.join(dir, f), s) };
}

test("changes: edited, new, renamed, deleted and binary files, with line numbers", async () => {
  const { dir, git, write } = repo();
  write("first é.txt", "x\n");
  assert.deepEqual(parseDiff((await changes(dir)).text).map((f) => [f.path, f.status]), [["first é.txt", "new"]], "before the first commit");
  write("a.js", "one\n-- two\nthree\n");
  write("gone", "x\n");
  write("old name", "a\nb\nc\nd\n");
  git("add", "."); git("commit", "-qm", "1");
  write("a.js", "one\n++ 2\nthree\nfour");
  fs.rmSync(path.join(dir, "gone"));
  git("mv", "old name", "new name");
  write("pic", Buffer.from([1, 0, 2]));
  const files = parseDiff((await changes(dir, "commit")).text);
  assert.deepEqual(files.map((f) => [f.path, f.status, f.added, f.removed, f.binary]),
    [["a.js", "changed", 2, 1, false], ["gone", "deleted", 0, 1, false], ["new name", "renamed", 0, 0, false], ["pic", "new", 0, 0, true]]);
  assert.deepEqual(files[0].hunks[0].lines.map((l) => [l.kind, l.old, l.now, l.text]),
    [["same", 1, 1, "one"], ["del", 2, null, "-- two"], ["add", null, 2, "++ 2"], ["same", 3, 3, "three"], ["add", null, 4, "four"]]);
  // the whole branch
  git("checkout", "-qb", "topic"); git("add", "."); git("commit", "-qm", "2");
  assert.equal((await changes(dir, "commit")).text, "");
  const b = await changes(dir, "branch");
  assert.equal(b.against, "main");
  assert.equal(parseDiff(b.text).length, 4);
  await assert.rejects(changes(os.tmpdir()), /not a git repository/);
});

test("worktrees: made once, next to the repository", async () => {
  const { dir, git, write } = repo();
  write("a", "1"); git("add", "."); git("commit", "-qm", "1");
  const w = await worktree(dir, "feat/x");
  assert.deepEqual(w, { path: `${dir}.worktrees/feat-x`, made: true });
  assert.equal(fs.readFileSync(path.join(w.path, "a"), "utf8"), "1");
  assert.deepEqual(await worktree(w.path, "feat/x"), { path: w.path, made: false });
  git("branch", "there");
  assert.equal((await worktree(w.path, "there")).path, `${dir}.worktrees/there`);
  await assert.rejects(worktree(dir, "a b"), /can't be a branch/);
  await assert.rejects(worktree(dir, "--force"), /can't be a branch/);
});

test("custom commands, and what an agent is told", () => {
  const { dir, write } = repo();
  fs.mkdirSync(path.join(dir, ".maeve")); fs.mkdirSync(path.join(dir, "sub"));
  write(".maeve/commands", "# ours\nTests = npm test -- --a=b\nbad line\n");
  write("mine", "Top = htop\n");
  assert.deepEqual(customCommands(path.join(dir, "mine"), path.join(dir, "sub")), [{ name: "Tests", run: "npm test -- --a=b", from: "app" }, { name: "Top", run: "htop", from: "yours" }]);
  assert.match(reviewMessage([{ path: "a.js", line: 3, code: "  x()", text: "why?" }]), /this review comment on[\s\S]*- a\.js:3 `x\(\)`\n {2}why\?/);
});

test("source control: some files, history, push and pull, discard", async () => {
  const { dir, git, write } = repo();
  git("config", "user.name", "t"); git("config", "user.email", "t@t"); git("config", "commit.gpgsign", "false");
  const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
  write("a", "1\n"); write("b", "1\n"); write("old", "1\n2\n3\n4\n");
  await commit(dir, "first", false);
  assert.deepEqual((await history(dir)).map((c) => [c.subject, c.pushed]), [["first", null]]);
  assert.deepEqual((await changes(dir, "commit")).at, { name: "main", tracks: false, ahead: 0, behind: 0 });
  write("a", "2\n"); write("b", "2\n"); write("[x]*", "new\n"); write("xy", "no\n");
  git("add", "b");
  await commit(dir, "second", false, null, ["a", "[x]*"]);
  assert.deepEqual(git("show", "--name-only", "--format=").trim().split("\n").sort(), ["[x]*", "a"]);
  assert.match(git("status", "--porcelain"), /^M  b\n\?\? xy\n$/, "what else was staged stays");
  await assert.rejects(commit(dir, "none", false, null, []), /no file/);
  // discard: the trash is the caller's
  const trashed = [];
  const trash = async (f) => { trashed.push(path.basename(f)); fs.rmSync(f); };
  await discard(dir, { path: "b", status: "changed" }, trash);
  await discard(dir, { path: "xy", status: "new" }, trash);
  fs.rmSync(path.join(dir, "a"));
  await discard(dir, { path: "a", status: "deleted" }, trash);
  git("mv", "old", "moved");
  await discard(dir, { path: "moved", from: "old", status: "renamed" }, trash);
  assert.deepEqual([read("a"), read("b"), read("old"), trashed], ["2\n", "1\n", "1\n2\n3\n4\n", ["xy", "moved"]]);
  assert.equal(git("status", "--porcelain"), "");
  // a server and someone else
  const far = path.join(dir, "..", "far.git"), other = path.join(dir, "..", "other");
  git("init", "-q", "--bare", "-b", "main", far); git("remote", "add", "origin", far);
  await sync(dir, "push");
  git("clone", "-q", far, other);
  fs.writeFileSync(path.join(other, "c"), "theirs\n");
  git("-C", other, "add", "."); git("-C", other, "commit", "-qm", "theirs"); git("-C", other, "push", "-q");
  git("fetch", "-q");
  assert.deepEqual((await changes(dir, "commit")).at, { name: "main", tracks: true, ahead: 0, behind: 1 });
  await sync(dir, "pull");
  assert.equal(read("c"), "theirs\n");
  write("a", "3\n");
  await commit(dir, "third", false);
  const log = await history(dir);
  assert.deepEqual(log.map((c) => [c.subject, c.pushed]), [["third", false], ["theirs", true], ["second", true], ["first", true]]);
  const one = await shown(dir, log[0].hash);
  assert.deepEqual([one.message, parseDiff(one.text).map((f) => f.path)], ["third", ["a"]]);
  await assert.rejects(shown(dir, "--output=x"), /no such commit/);
  fs.rmSync(path.join(dir, ".."), { recursive: true });
});
