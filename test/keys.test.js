const test = require("node:test");
const assert = require("node:assert/strict");
const { readShortcut, readShortcuts, shortcuts, fullScreenKeys, pressed } = require("../src/shared/keys");
const { check } = require("../src/shared/settings");
const load = require("./bundle");
const { score } = load("palette.js", { window: {}, document: {} });

test("shortcuts are read, checked and applied", () => {
  assert.equal(readShortcut("control+shift+x").value, "Ctrl+Shift+X");
  assert.equal(readShortcut("f12").value, "F12");
  assert.equal(readShortcut("Ctrl++").value, "Ctrl+Plus");
  for (const bad of ["x", "Shift+x", "Ctrl+", "Hyper+x", ""]) assert.ok(readShortcut(bad).error, bad);
  assert.deepEqual(readShortcuts("split-right: ctrl+alt+s, find: none, settings: Ctrl+,").map, { "split-right": "Ctrl+Alt+S", find: null, settings: "Ctrl+," });
  assert.match(check("shortcuts", "fly: Ctrl+X").error, /no command is called "fly"/);
  const now = shortcuts(false, "split-right: Ctrl+Shift+T");
  assert.deepEqual([now["split-right"], now["new-workspace"], now["split-down"]], ["Ctrl+Shift+T", null, "Ctrl+Shift+E"]);
  // in whatever order the keys are written
  const swapped = shortcuts(false, "split-right: Shift+Ctrl+P, split-down: Alt+Shift+Ctrl+T");
  assert.deepEqual([swapped["command-palette"], swapped["reopen-closed"]], [null, null]);
});

test("F3 is a full-screen program's, unless Find Next has another key", () => {
  assert.deepEqual(fullScreenKeys(false, "Ctrl+PageUp", null), ["Ctrl+PageUp", "F3", "Shift+F3"]);
  assert.deepEqual(fullScreenKeys(false, null, "find-next: Ctrl+Alt+G, find-prev: none"), []);
  assert.deepEqual(fullScreenKeys(true, null, null), []);
});

test("a keydown is matched to its shortcut", () => {
  const e = (key, code, mods = "") => ({ key, code, ctrlKey: mods.includes("c"), altKey: mods.includes("a"), shiftKey: mods.includes("s"), metaKey: mods.includes("m") });
  assert.ok(pressed(e("PageDown", "PageDown", "c"), "Ctrl+PageDown"));
  assert.ok(pressed(e("ß", "KeyS", "ca"), "Ctrl+Alt+S"));
  assert.ok(!pressed(e("s", "KeyS", "c"), "Ctrl+Alt+S"));
  assert.ok(!pressed(e("s", "KeyS", ""), null));
});

test("the palette finds what is meant", () => {
  const best = (q, all) => all.map((t) => [score(t, q), t]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0])[0]?.[1];
  assert.equal(best("split", ["Unsplit it", "Split Right"]), "Split Right");
  assert.equal(best("right split", ["Split Down", "Split Right"]), "Split Right");
  assert.equal(best("nwt", ["Copy", "New Worktree"]), "New Worktree");
  assert.equal(best("zzz", ["Copy"]), undefined);
});
