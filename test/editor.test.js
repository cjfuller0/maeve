const test = require("node:test");
const assert = require("node:assert/strict");
const { editorCommand } = require("../src/shared/editor");
const { optionIsAlt } = require("../src/shared/keys");

test("a file and its line go where the user's editor wants them", () => {
  const cases = [
    ["code", "/a/b.js", 12, "code -g /a/b.js:12", false],
    ["code -r", "/a/b.js", 0, "code -r /a/b.js", false],
    ["zed", "/a/b c.js", 3, "zed '/a/b c.js:3'", false],
    ["nvim", "/a/b.js", 7, "nvim +7 /a/b.js", true],
    ["emacs", "/a/b.js", 7, "emacs +7 /a/b.js", false],
    ["emacs -nw", "/a/b.js", 7, "emacs -nw +7 /a/b.js", true],
    ["gedit", "/a/b.js", 7, "gedit /a/b.js", false],
    ["my-edit {file} --at {line}", "/a/$(x).js", 0, "my-edit '/a/$(x).js' --at 1", false],
    ["vim {file}", "/a/it's.js", 2, `vim '/a/it'\\''s.js'`, true],
  ];
  for (const [setting, file, line, command, terminal] of cases) assert.deepEqual(editorCommand(setting, file, line), { command, terminal }, setting);
});

test("the Option key is Alt on the side that the setting says", () => {
  const sides = (s) => [optionIsAlt(s, 1), optionIsAlt(s, 2)];
  assert.deepEqual(sides("alt"), [true, true]);
  assert.deepEqual(sides("left-alt"), [true, false]);
  assert.deepEqual(sides("right-alt"), [false, true]);
  assert.deepEqual(sides("text"), [false, false]);
});
