const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { script, COMMANDS } = require("../src/cli/completion");
const review = require("../src/main/review");

test("completion: every shell's script parses, and bash's offers what there is", () => {
  const words = execFileSync("bash", ["-c", `${script("bash")}\nCOMP_WORDS=(maeve config se); COMP_CWORD=2; _maeve; echo "\${COMPREPLY[@]}"; COMP_WORDS=(maeve wo); COMP_CWORD=1; _maeve; echo "\${COMPREPLY[@]}"`], { encoding: "utf8" });
  assert.equal(words, "set\nworkspace worktree\n");
  for (const s of ["zsh", "fish"]) {
    const bin = ["/usr/bin", "/bin"].map((d) => path.join(d, s)).find((f) => fs.existsSync(f));
    if (bin) execFileSync(bin, ["-n", "-c", script(s)]);
  }
  const cli = fs.readFileSync(path.join(__dirname, "..", "src", "cli", "maeve.js"), "utf8");
  for (const c of COMMANDS.filter((x) => x !== "help")) assert.ok(cli.includes(`"${c}"`), `${c} is not a command`);
});

test("committing from the review, and removing a worktree that has nothing unsaved", async () => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-git-")));
  const dir = path.join(top, "repo");
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git("config", "user.name", "a");
  git("config", "user.email", "a@b");
  git("config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(dir, "a"), "1");
  await review.commit(dir, "first; $(x)", false);
  assert.equal(git("log", "--format=%s"), "first; $(x)");
  fs.writeFileSync(path.join(dir, "a"), "2");
  await assert.rejects(review.commit(dir, "second", true), /Committed, but not pushed/);
  const { path: tree } = await review.worktree(dir, "side");
  assert.equal(await review.isWorktree(dir), null);
  assert.deepEqual(await review.isWorktree(tree), { clean: true, ignored: [] });
  fs.writeFileSync(path.join(tree, "b"), "1");
  assert.deepEqual(await review.isWorktree(tree), { clean: false, ignored: [] });
  await assert.rejects(review.removeWorktree(tree));
  fs.rmSync(path.join(tree, "b"));
  // what git ignores would go with the folder: it is named
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), ".env\nout\n");
  fs.writeFileSync(path.join(tree, ".env"), "1");
  fs.mkdirSync(path.join(tree, "out"));
  fs.writeFileSync(path.join(tree, "out", "x"), "1");
  assert.deepEqual(await review.isWorktree(tree), { clean: true, ignored: [".env", "out/"] });
  await review.removeWorktree(tree);
  assert.ok(!fs.existsSync(tree) && git("branch", "--list", "side"));
  fs.rmSync(top, { recursive: true });
});
