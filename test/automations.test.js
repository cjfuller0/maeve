const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Automations, parse, matches } = require("../src/main/automations");
const { script, COMMANDS } = require("../src/cli/completion");
const layouts = require("../src/main/layouts");
const review = require("../src/main/review");

test("automations: rules, and what happened only ever in variables", async () => {
  const { rules, problems } = parse('# x\nnotification = a\nstatus "needs input" = b = c\nstatus Ready = d\nnope = e\n');
  assert.deepEqual(rules.map((r) => [r.event, r.has, r.run]), [["notification", "", "a"], ["status", "needs input", "b = c"], ["status", "ready", "d"]]);
  assert.equal(problems.length, 1);
  assert.ok(matches(rules[1], { event: "status", value: "Needs input" }));
  assert.ok(!matches(rules[1], { event: "status", value: "Ready" }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-auto-"));
  fs.writeFileSync(path.join(dir, "a"), `notification = printf %s "$MAEVE_BODY" > ${dir}/out\n`);
  new Automations(path.join(dir, "a")).happened({ event: "notification", body: "$(touch pwned); `id`" });
  for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, "out")); i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.readFileSync(path.join(dir, "out"), "utf8"), "$(touch pwned); `id`");
  fs.rmSync(dir, { recursive: true });
});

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

test("a saved layout fits another folder", () => {
  const l = { split: "h", ratio: 0.5, a: { cwd: "/p/x", id: "aaaaaaaaaaaa", claude: "s" }, b: { tabs: [], cwd: "/etc", run: "top" } };
  delete l.b.tabs;
  const saved = layouts.portable(l, "/p");
  assert.deepEqual(saved.a, { cwd: "x" });
  assert.deepEqual(layouts.placed(saved, "/q").a, { cwd: "/q/x" });
  assert.deepEqual(layouts.placed(saved, "/q").b, { cwd: "/etc", run: "top" });
});

test("a layout says all that it starts, now or later, wherever that hides", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-layout-"));
  const dir = path.join(base, ".maeve", "layouts");
  fs.mkdirSync(dir, { recursive: true });
  const load = (l) => {
    fs.writeFileSync(path.join(dir, "x.json"), JSON.stringify(l));
    return layouts.load(path.join(base, "none"), "x", base);
  };
  assert.deepEqual(load({ cwd: ".", run: "a", resume: "b" }).commands, ["a", "b"]);
  assert.deepEqual(load({ tabs: [], run: "a" }).commands, ["a"]);
  assert.deepEqual(load({ split: "h", a: { tabs: [{ layout: {} }], run: "a" }, b: { run: "b" } }).commands, ["a", "b"]);
  assert.deepEqual(load({ tabs: [{ layout: { run: "a" } }, { layout: { split: "v", a: {}, b: { resume: "b" } } }] }).commands, ["a", "b"]);
  const r = load({ run: ["a"], resume: 1, claude: "s", codex: "s", asleep: "s", status: {} });
  assert.deepEqual([r.commands, r.layout], [[], { cwd: base }]);
  fs.rmSync(base, { recursive: true });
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
