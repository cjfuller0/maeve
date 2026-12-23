const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { BY_KEY, defaults, check, parse, update, migrate, template } = require("../src/shared/settings");
const file = require("../src/shared/settings-file");

test("a new file sets nothing, and every setting can be uncommented as it stands", () => {
  const t = template("~/x");
  assert.deepEqual(parse(t), { values: defaults(), problems: [] });
  const keys = [...BY_KEY.keys()].join("|");
  const on = t.replace(new RegExp(`^# ((?:${keys}) = )`, "gm"), "$1");
  assert.equal(on.match(/^[a-z-]+ = /gm).length, BY_KEY.size);
  assert.deepEqual(parse(on), { values: defaults(), problems: [] });
});

test("values: friendly booleans, notes, quotes, underscores, lists, auto", () => {
  const { values: v, problems } = parse('copy_on_select = yes # handy\nfont-family = "Fira # Code"\nFont-Size=15\nusage-vendors = claude, codex\nshell = auto\n');
  assert.deepEqual(problems, []);
  assert.equal(v["copy-on-select"], true);
  assert.equal(v["font-family"], "Fira # Code");
  assert.equal(v["font-size"], 15);
  assert.deepEqual(v["usage-vendors"], ["claude", "codex"]);
  assert.equal(v.shell, null);
});

test("mistakes are reported by line and leave the default", () => {
  const { values, problems } = parse("font-size = huge\n\nscrolback = 5\nnonsense\n");
  assert.equal(values["font-size"], null);
  assert.deepEqual(problems.map((p) => p.line), [1, 3, 4]);
  assert.ok(check("scrollback", 1.5).error);
  assert.ok(check("shell", "a\nb").error);
});

test("a change touches only its own line; a reset comments it out", () => {
  const mine = "# my notes\nscrollback = 5  # small\nmystery = 1\n";
  const a = update(mine, { scrollback: 9000, "show-ci": false });
  assert.equal(a, "# my notes\nscrollback = 9000  # small\nmystery = 1\nshow-ci = false\n");
  assert.equal(update(a, { scrollback: 20000 }).split("\n")[1], "# scrollback = 20000");
  const t = update(template("x"), { "font-size": 16 });
  assert.equal(t.split("\n").length, template("x").split("\n").length);
  assert.equal(parse(t).values["font-size"], 16);
});

test("an older file's appearance becomes a theme, or matching the system", () => {
  const old = (mode, dark) => `# mine\n# Follow the system, or always use the light or dark theme (system, light, dark)\n${mode}\n\n`
    + `# See them all with: maeve theme list\n${dark}\n\n# Used when the appearance is light\n# light-theme = Maeve Light\n\nscrollback = 5  # small\n`;
  const read = (text) => {
    const now = migrate(text);
    assert.equal(migrate(now), now);
    assert.doesNotMatch(now, /appearance|always use/);
    assert.match(now, /^# mine\n[\s\S]*\nscrollback = 5 {2}# small\n$/);
    const { values: v, problems } = parse(now);
    assert.deepEqual(problems, []);
    return [v.theme, v["match-system"], v["dark-theme"], v["light-theme"]];
  };
  assert.deepEqual(read(old("appearance = system", "dark-theme = Nord")), ["Nord", true, "Nord", "Maeve Light"]);
  assert.deepEqual(read(old("# appearance = dark", "dark-theme = Nord")), ["Nord", false, "Nord", "Maeve Light"]);
  assert.deepEqual(read(old("appearance = light", "# dark-theme = Maeve Dark")), ["Maeve Light", false, "Maeve Dark", "Maeve Light"]);
  assert.equal(migrate("dark-theme = Nord\n"), "dark-theme = Nord\n");
  assert.equal(migrate(template("x")), template("x"));
});

test("the file: same place everywhere, created once, symlinks kept", () => {
  assert.equal(file.settingsPath({ XDG_CONFIG_HOME: "/else" }, "/h"), "/h/.config/maeve/maeve.conf");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-conf-"));
  const real = path.join(d, "dotfiles.conf");
  const link = path.join(d, "a", "maeve.conf");
  fs.writeFileSync(real, "scrollback = 7\n");
  fs.mkdirSync(path.dirname(link));
  fs.symlinkSync(real, link);
  file.ensure(link);
  file.change(link, { "cursor-blink": true });
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(real, "utf8"), "scrollback = 7\ncursor-blink = true\n");
  assert.throws(() => file.change(link, { scrollback: -1 }), /scrollback must be/);
  fs.rmSync(d, { recursive: true });
});

test("maeve config: path, set, get, reset and a helpful error", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-conf-"));
  const cli = (...a) => execFileSync(process.execPath, [path.join(__dirname, "..", "src", "cli", "maeve.js"), "config", ...a],
    { env: { ...process.env, MAEVE_STATE_DIR: d }, encoding: "utf8", stdio: "pipe" }).trim();
  assert.equal(cli("path"), path.join(d, "maeve.conf"));
  cli("set", "dark-theme", "catppuccin", "mocha");
  assert.equal(cli("get", "dark-theme"), "Catppuccin Mocha");
  assert.match(cli(), /Settings file: .*maeve\.conf[\s\S]*dark-theme = Catppuccin Mocha/);
  cli("reset", "dark-theme");
  assert.equal(cli("get", "dark-theme"), "Maeve Dark");
  assert.throws(() => cli("set", "light-theme", "Nord"), /Nord is a dark theme/);
  assert.throws(() => cli("set", "font", "x"), /did you mean font-family/);
  fs.rmSync(d, { recursive: true });
});

test("colours by their number without quotes, and values in their usual spelling", () => {
  const read = (line) => { const { values, problems } = parse(`${line}\n`); assert.deepEqual(problems, [], line); return values; };
  assert.equal(read("selected-colour = #ff8800")["selected-colour"], "#ff8800");
  assert.equal(read("selected-colour = #FF8800  # mine")["selected-colour"], "#ff8800");
  assert.equal(read("selected-colour = # none yet")["selected-colour"], null);
  assert.equal(read("status-colours = needs-input: #ff8800, ready: #aaaaaa # both")["status-colours"], "needs-input: #ff8800, ready: #aaaaaa");
  assert.equal(read("selected-colour = Grey")["selected-colour"], "gray");
  assert.equal(read("global-shortcut = ctrl++")["global-shortcut"], "Ctrl+Plus");
  assert.equal(update("selected-colour = #ff8800 # mine\n", { "selected-colour": "blue" }), "selected-colour = blue  # mine\n");
});
