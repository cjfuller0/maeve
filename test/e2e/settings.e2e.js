const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

/** A home with a week of Claude and Codex logs. */
function fakeHome(base) {
  const home = path.join(base, "home");
  const at = (h) => new Date(Date.now() - h * 3600_000);
  const proj = path.join(home, ".claude", "projects", "-p");
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, "s.jsonl"), [1, 20, 45, 70, 100].map((h, i) => JSON.stringify({
    type: "assistant", timestamp: at(h).toISOString(), sessionId: `s${i % 2}`, message: { id: `m${h}`, usage: { input_tokens: 100000, output_tokens: 50000 } },
  })).join("\n") + "\n");
  const d = at(30);
  const day = path.join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, "rollout-a.jsonl"), JSON.stringify({
    type: "event_msg", timestamp: d.toISOString(), payload: { type: "token_count",
      info: { total_token_usage: { input_tokens: 200000, output_tokens: 50000, total_tokens: 250000 } },
      rate_limits: { primary: { used_percent: 42, window_minutes: 300, resets_at: Date.now() / 1000 + 3600 } } },
  }) + "\n");
  return home;
}

test("settings from the window, the file and the CLI; vendors compared", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  dirs.home = fakeHome(dirs.base);
  const { app, win } = await launch(dirs);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const shot = (name) => win.screenshot({ path: path.join(dirs.base, `${name}.png`) });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 800));
  const conf = path.join(dirs.state, "maeve.conf");
  const until = (fn, arg) => win.waitForFunction(fn, arg, { timeout: 10_000 });

  // usage: 750k Claude tokens against 250k Codex over the week
  await until(() => /Claude\s*750k\s*75%[\s\S]*Codex\s*250k\s*25%/.test(document.querySelector(".usage").textContent));
  await shot("usage");
  await win.click(".usage-toggle");
  assert.match(await win.textContent(".usage-table"), /Claude75%750k2/);
  await shot("usage-table");
  await win.click(".usage-toggle");

  // the window writes the file
  await win.evaluate(() => window.__maeve.command("settings"));
  assert.match(await win.textContent(".set-path"), /maeve\.conf$/);
  await shot("settings");
  await win.locator('[data-key="cursor-blink"] input').check();
  await until(() => window.__maeve.cur.panes[0].term.options.cursorBlink === true);
  await win.fill('[data-key="font-size"] input', "17");
  await win.press('[data-key="font-size"] input', "Enter");
  await until(() => window.__maeve.cur.panes[0].term.options.fontSize === 17);
  assert.match(fs.readFileSync(conf, "utf8"), /^cursor-blink = true$/m);
  assert.match(fs.readFileSync(conf, "utf8"), /^font-size = 17$/m);
  await win.fill('[data-key="font-size"] input', "900");
  await win.press('[data-key="font-size"] input', "Enter");
  await win.waitForSelector('[data-key="font-size"] .set-problem');
  assert.equal(await win.evaluate(() => document.activeElement.getAttribute("aria-label")), "Font size");
  assert.match(fs.readFileSync(conf, "utf8"), /^font-size = 17$/m);

  // an edit to the file shows up in the app, mistakes and all
  fs.appendFileSync(conf, "scrollback = 1234\ntheme = Dracula\nfont-colour = red\n");
  await until(() => window.__maeve.cur.panes[0].term.options.scrollback === 1234 && window.__maeve.theme.name === "Dracula");
  await until(() => /Line \d+: unknown setting "font-colour"/.test(document.querySelector(".set-body")?.textContent || ""));
  await shot("settings-problem");
  await win.keyboard.press("Escape");
  assert.equal(await win.evaluate(() => window.__maeve.settingsPanel.isOpen), false);

  // the CLI, in a pane
  await type(win, "maeve config set usage-period 24h && maeve config get usage-period\r");
  await waitForText(win, /saved in/);
  await until(() => /Claude\s*300k/.test(document.querySelector(".usage").textContent));
  // one vendor has all the tokens, so there are no shares to show
  assert.equal(await win.evaluate(() => document.querySelectorAll(".usage-pct, .usage-share").length), 0);

  // a theme picked in the picker lands in the file
  const inFile = async (re) => {
    for (let i = 0; i < 50 && !re.test(fs.readFileSync(conf, "utf8")); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(fs.readFileSync(conf, "utf8"), re);
  };
  const theme = (name) => until((n) => window.__maeve.theme.name === n, name);
  const native = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const pick = async (name) => {
    await win.fill(".tp-search", name);
    await win.press(".tp-search", "Enter");
  };
  await win.evaluate(() => window.__maeve.command("themes"));
  await pick("Paper");
  await inFile(/^theme = Paper$/m);
  await theme("Paper");
  assert.equal(await native(), "light"); // menus go with the theme

  // matching the system: Paper carries over as the light one, and each takes its own kind
  await win.emulateMedia({ colorScheme: "light" });
  await win.evaluate(() => window.__maeve.command("themes"));
  await win.click(".tp-match");
  await inFile(/^match-system = true$/m);
  await inFile(/^light-theme = Paper$/m);
  assert.equal(await native(), "system");
  await win.fill(".tp-search", "Nord");
  assert.equal(await win.evaluate(() => window.__maeve.picker.shown.some((t) => t.dark)), false);
  await win.fill(".tp-search", "");
  await win.click(".tp-slots button:has-text('Dark:')");
  await theme("Maeve Dark"); // shown while choosing it
  await shot("match-system");
  await win.fill(".tp-search", "Dracula");
  await win.click(".tp-row:has-text('Dracula')");
  await inFile(/^dark-theme = Dracula$/m);
  await theme("Dracula");
  await win.press(".tp-search", "Enter");
  await theme("Paper"); // the system is light
  await win.emulateMedia({ colorScheme: "dark" });
  await theme("Dracula");
  await win.emulateMedia({ colorScheme: "light" });
  await theme("Paper");

  // the CLI: a theme by name stops the matching
  await win.evaluate(() => window.__maeve.cur.focused.focus());
  await type(win, "maeve theme set Nord\r");
  await theme("Nord");
  await inFile(/^# match-system = false$/m);
  await win.emulateMedia({ colorScheme: "dark" });
  await win.emulateMedia({ colorScheme: "light" });
  await theme("Nord");
  assert.equal(await native(), "dark");

  // edit in a terminal
  await win.evaluate(() => window.__maeve.command("settings"));
  await win.click("text=Edit in a terminal");
  await until(() => window.__maeve.cur.name === "Maeve settings");
  await waitForText(win, /Maeve settings/);
  await shot("edit");
  await app.close();
  assert.deepEqual(errors, []);
  console.log("screenshots:", dirs.base);

  const again = await launch(dirs);
  assert.equal(await again.win.evaluate(() => window.__maeve.theme.name), "Nord");
  await again.app.close();
});
