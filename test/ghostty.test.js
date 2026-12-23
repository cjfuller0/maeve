const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const g = require("../src/shared/ghostty");
const { readFolderColours, folderColour } = require("../src/shared/colours");
const { readKeyList } = require("../src/shared/keys");

const palette = Array.from({ length: 16 }, (_, i) => `palette = ${i}=#0000${i.toString(16)}0`).join("\n");

test("a Ghostty config becomes settings, and a theme for its own colours", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-ghostty-"));
  fs.writeFileSync(path.join(dir, "config"), `font-family = "JetBrains Mono"\nfont-family = Emoji\nfont-size = 12\ntheme = nord\ncursor-style = bar\nconfig-file = ?more\nconfig-file = config\n`);
  fs.writeFileSync(path.join(dir, "more"), "background = #123\ncursor-style-blink = false\n");
  const pairs = g.readConfig(path.join(dir, "config"));
  const nord = g.colours(g.lines(`background = 2e3440\nforeground = d8dee9\n${palette}`));
  const r = g.fromConfig(pairs, (n) => (n === "nord" ? { name: "Nord", colours: nord } : null));
  assert.equal(r.settings["font-family"], "JetBrains Mono");
  assert.equal(r.settings["cursor-style"], "bar");
  assert.equal(r.settings["cursor-blink"], false);
  assert.equal(r.settings.theme, "My Ghostty");
  assert.deepEqual(r.colours.split(" ").slice(0, 2), ["112233", "d8dee9"]);
  const two = g.fromConfig(g.lines("theme = light:A,dark:B"), (n) => ({ name: n }));
  assert.deepEqual(two.settings, { "match-system": true, "light-theme": "A", "dark-theme": "B" });
  assert.deepEqual(g.fromConfig(g.lines("theme = nope"), () => null).missing, ["nope"]);

  fs.writeFileSync(path.join(dir, "Mine"), `background = 000000\nforeground = ffffff\n${palette}`);
  assert.deepEqual(Object.keys(g.themesIn(dir)), ["Mine"]);
  fs.rmSync(dir, { recursive: true });
});

test("colours by folder: the deepest folder counts", () => {
  const { rules } = readFolderColours("~/code: blue, ~/code/maeve/: #ff8800");
  assert.equal(folderColour(rules, "/h/code/maeve/src", "/h"), "#ff8800");
  assert.equal(folderColour(rules, "/h/code/maeve2", "/h"), "blue");
  assert.equal(folderColour(rules, "/h", "/h"), null);
  assert.match(readFolderColours("~/x: bluish").error, /not a colour/);
  assert.deepEqual(readKeyList("Ctrl+PageUp, ctrl+shift+,").list, ["Ctrl+PageUp", "Ctrl+Shift+,"]);
});
