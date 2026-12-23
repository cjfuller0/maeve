const test = require("node:test");
const assert = require("node:assert/strict");
const { readQuestion, sameQuestion } = require("../src/shared/question");
const read = (s) => readQuestion(s.split("\n"));

test("Claude Code's permission prompt: the command, the question and the choices", () => {
  const q = read(`
● I'll run the tests.

────────────────────────────────────────────
 Bash command

   npm test
   Run the unit tests

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for npm test commands in
      /home/me/project
   3. No, and tell Claude what to do differently (esc)

 Esc to cancel · Tab to amend
`);
  assert.equal(q.text, "Bash command\n\n  npm test\n  Run the unit tests\n\nDo you want to proceed?");
  assert.deepEqual(q.options.map((o) => o.label.slice(0, 9)), ["Yes", "Yes, and ", "No, and t"]);
  assert.deepEqual([q.selected, q.multi], [0, false]);
});

test("Codex's, boxed ones, moved pointers and tick boxes", () => {
  const codex = read(`
  Would you like to run the following command?

  $ rm -rf build

  1. Yes, proceed (y)
› 2. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel
`);
  assert.deepEqual([codex.selected, codex.options.length], [1, 2]);
  assert.match(codex.text, /^Would you like[\s\S]*\$ rm -rf build$/);
  const boxed = read(`╭────────────╮
│ Allow it?  │
│ ● 1. Yes   │
│   2. No    │
╰────────────╯`);
  assert.deepEqual([boxed.text, boxed.options.map((o) => o.label)], ["Allow it?", ["Yes", "No"]]);
  const ticks = read("Which?\n❯ 1. [ ] Tests\n     Run them\n  2. [x] Docs\n  3. Type something\n");
  assert.deepEqual([ticks.multi, ticks.options[2].own], [true, true]);
  assert.ok(sameQuestion(codex, { ...codex, selected: 0 }));
  assert.ok(!sameQuestion(codex, boxed));
});

test("a menu without numbers, as Claude Code asks about a new folder", () => {
  const q = read(`
────────────────────────────
 Trust this folder?
 /tmp/work
 Files here can run code
 without asking.
 ❯ No, exit
   Yes, I trust this folder
 enter to confirm · esc to
 cancel`);
  assert.deepEqual([q.options.map((o) => o.label), q.selected], [["No, exit", "Yes, I trust this folder"], 0]);
  assert.equal(q.text, "Trust this folder?\n/tmp/work\nFiles here can run code\nwithout asking.");
  assert.equal(read("❯ No, exit\n  Yes\n"), null, "no hint, no question");
  assert.equal(read("────\n❯ fix the menu\n────\n  ? for shortcuts\n"), null, "the prompt box");
});

test("lists that aren't questions", () => {
  assert.equal(read("Steps:\n1. Build\n2. Test\n"), null);
  assert.equal(read("❯ 1. only one\n"), null);
  assert.equal(read(`Pick\n❯ 1. Yes\n  2. No\n${"later output\n".repeat(8)}`), null);
  assert.equal(read("❯ 2. b\n  3. c\n"), null);
  assert.equal(read(""), null);
});
