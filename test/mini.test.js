const test = require("node:test");
const assert = require("node:assert/strict");
const load = require("./bundle");
const { pickLines } = load("mini.js", { window: {}, document: {} });
const pick = (text, n, agent) => {
  const lines = text.split("\n");
  return pickLines(lines, n, agent).map((i) => lines[i].trim());
};

test("a preview shows the latest lines that say something", () => {
  assert.deepEqual(pick("one\n\ntwo\n─────\nthree\n\n", 2), ["two", "three"]);
  const claude = "● Editing app.js\n\n✻ Baking… (3s)\n\n───────────\n❯ \n───────────\n  ? for shortcuts\n";
  assert.deepEqual(pick(claude, 5, true), ["● Editing app.js", "✻ Baking… (3s)"]);
  assert.deepEqual(pick(claude, 2), ["❯", "? for shortcuts"], "only for agents");
  assert.deepEqual(pick("text\n❯ 1. Yes\n  2. No", 5, true), ["text", "❯ 1. Yes", "2. No"], "no box");
});
