const test = require("node:test");
const assert = require("node:assert/strict");
const { readHighlights, matches } = require("../src/shared/highlights");

test("highlights: words and patterns with colours", () => {
  const { rules } = readHighlights("error: red, C++: blue, /took \\d+,?\\d*ms/: #FF8800, /a\\/b:/: green");
  assert.deepEqual(rules.map((r) => [r.re.source, r.color]), [["error", "red"], ["C\\+\\+", "blue"], ["took \\d+,?\\d*ms", "#ff8800"], ["a\\/b:", "green"]]);
  assert.deepEqual(matches(rules, "Error in c++ took 12ms a/b: errors"), [[0, 5, "red"], [28, 5, "red"], [9, 3, "blue"], [13, 9, "#ff8800"], [23, 4, "green"]].map((x) => x));
  assert.deepEqual(matches(readHighlights("/x*/: red").rules, "axxb"), [[1, 2, "red"]]);
  for (const bad of ["error", "error: mauve", "/(/: red"]) assert.ok(readHighlights(bad).error, bad);
  assert.deepEqual(readHighlights("").rules, []);
});
