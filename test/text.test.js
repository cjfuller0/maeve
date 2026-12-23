const test = require("node:test");
const assert = require("node:assert/strict");
const { oneLine } = require("../src/shared/text");
const { readStatusColours, statusColour, readOneColour } = require("../src/shared/colours");
const { numberKeys, pressed } = require("../src/shared/keys");

test("wrapped text becomes one line", () => {
  const cases = [
    ["docker run --rm \\\n  -v a:b \\\n  image", "docker run --rm -v a:b image"],
    ["  curl -fsSL one\n  two three", "curl -fsSL one two three"],
    ["│ npm run build │\n│ -- --watch    │", "npm run build -- --watch"],
    ["https://example.com/abc/de\nf/ghi", "https://example.com/abc/def/ghi"],
    ["only this  ", "only this"],
    ["a\n\nb", "a b"],
  ];
  for (const [text, want] of cases) assert.equal(oneLine(text, 26), want);
  assert.equal(oneLine("see https://x.y\nthen go", 80), "see https://x.y then go");
});

test("status colours, number keys, and keyboards without Latin letters", () => {
  const { map } = readStatusColours("running: blue, Needs input: #FF8800");
  assert.deepEqual([statusColour(map, "Running"), statusColour(map, "Needs input"), statusColour(map, "Ready"), statusColour(map, "anything")], ["blue", "#ff8800", null, null]);
  assert.ok(readStatusColours("busy: red").error);
  assert.ok(readOneColour("mauve").error);
  assert.equal(numberKeys(false, "auto")[0], "Alt+1");
  assert.equal(numberKeys(true, "auto")[8], "Cmd+9");
  assert.deepEqual([numberKeys(false, "none"), numberKeys(false, "ctrl+shift")[2]], [[], "Ctrl+Shift+3"]);
  const e = (key, code) => ({ key, code, ctrlKey: true, altKey: false, shiftKey: true, metaKey: false });
  assert.ok(pressed(e("Х", "BracketLeft"), "Ctrl+Shift+["));
  assert.ok(pressed(e("Е", "KeyT"), "Ctrl+Shift+T"));
  assert.ok(!pressed(e("Х", "BracketLeft"), "Ctrl+Shift+]"));
});
