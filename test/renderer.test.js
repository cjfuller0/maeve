const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const load = require("./bundle");
const { themeNames, checkTheme } = require("../src/cli/maeve");

const themes = load("themes.js");
const util = load("util.js");
const { shellWord } = load("drop.js", { window: {} });

test("every theme has all its colours, and text that can be told from its background", () => {
  const keys = ["foreground", "cursor", "selectionBackground", "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
    "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"];
  const all = themes.listThemes();
  assert.ok(all.length > 800);
  assert.equal(new Set(all.map((t) => t.name.toLowerCase())).size, all.length, "names are unique");
  for (const { name, dark } of all) {
    const t = themes.getTheme(name);
    assert.equal(t.name, name);
    assert.equal(t.dark, dark, name);
    for (const k of keys) assert.match(t.term[k], /^#[0-9a-f]{6}([0-9a-f]{2})?$/i, `${name} ${k}`);
    assert.notEqual(t.vars["--fg"].toLowerCase(), t.vars["--bg"].toLowerCase(), name);
  }
});

test("themes are found whatever the case; unknown ones fall back", () => {
  assert.equal(themes.findTheme("  catppuccin MOCHA "), "Catppuccin Mocha");
  assert.equal(themes.findTheme("nope"), null);
  assert.equal(themes.getTheme("nope").name, themes.DEFAULT_DARK);
  assert.equal(themes.getTheme(themes.DEFAULT_LIGHT).dark, false);
});

test("one theme, or a pair that only takes its own kind", () => {
  const { defaults } = require("../src/shared/settings");
  const read = (v) => themes.readThemes({ ...defaults(), ...v });
  assert.deepEqual(read({}), { cfg: { match: false, theme: "Maeve Dark", dark: "Maeve Dark", light: "Maeve Light" }, problems: [] });
  assert.equal(read({ theme: "paper" }).cfg.theme, "Paper");
  const bad = read({ "dark-theme": "Paper", "light-theme": "nope" });
  assert.deepEqual([bad.cfg.dark, bad.cfg.light], ["Maeve Dark", "Maeve Light"]);
  assert.match(bad.problems.join("\n"), /dark-theme: Paper is a light theme\nlight-theme: there is no theme called "nope"/);

  // matching the system keeps the theme in use, but not over one already picked
  const on = themes.withMatch(read({ theme: "Paper" }).cfg, true);
  assert.deepEqual(on, { match: true, theme: "Paper", dark: "Maeve Dark", light: "Paper" });
  assert.equal(themes.withMatch(read({ theme: "Nord", "dark-theme": "Dracula" }).cfg, true).dark, "Dracula");
  assert.equal(themes.withMatch(on, false).theme, "Paper");
});

test("the CLI, which reads the theme files itself, agrees with the app", () => {
  const plain = (l) => l.map(({ name, dark }) => `${name} ${dark}`).sort();
  assert.deepEqual(plain(themeNames()), plain(themes.listThemes()));
  assert.throws(() => checkTheme("catppuccin", themeNames()), /did you mean: .*Mocha/);
  assert.throws(() => checkTheme("Paper", themeNames(), "dark"), /Paper is a light theme/);
});

test("a dropped path is one word to the shell, exactly as it was", () => {
  for (const p of ["/a/plain-file_1.txt", "/it's a (new) $HOME `id` & \"x\"; *.png", "/tab\tnew\nline\\n'q'", "/été/日本語 1.png", "/~x!#[a]{b}"]) {
    const out = execFileSync("bash", ["-c", `printf '%s|' ${shellWord(p)}`], { encoding: "utf8" });
    assert.equal(out, `${p}|`);
    assert.doesNotMatch(shellWord(p), /[\n\r\x1b]/);
  }
  assert.equal(shellWord("/a b.png"), "/a\\ b.png");
});

test("small helpers: times, tokens, names, colours", () => {
  assert.equal(util.ago(Date.now() - 5000), "just now");
  assert.equal(util.ago(Date.now() - 3 * 3600_000), "3h ago");
  assert.equal(util.until(Date.now() - 1000), "0m");
  assert.match(util.until(Date.now() + 26 * 3600_000 + 5000), /^1d 2h$/);
  assert.deepEqual([999, 1500, 25_000, 2_500_000].map(util.fmtTokens), ["999", "1.5k", "25k", "2.5M"]);
  assert.deepEqual(["/a/b/", "/", ""].map(util.basename), ["b", "/", "/"]);
  assert.equal(util.resolveColor("green"), "#98c379");
  assert.equal(util.resolveColor("#abc"), "#abc");
  assert.equal(util.resolveColor("red; background: url(x)"), null);
});
