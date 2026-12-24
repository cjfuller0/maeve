// Records docs/demo.gif, the picture at the top of the README: the real app, with scripted
// stand-ins for the agents, in a home of its own so that nothing of yours is in it.
//   npm run build:renderer && node scripts/demo.js     (needs ffmpeg)
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs } = require("../test/e2e/harness");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIM = "\\e[2m", OFF = "\\e[0m", GREEN = "\\e[32m";
const say = (lines, wait) => lines.map((l) => `printf '%b\\n' "${l}"; sleep ${wait}`).join("\n");
const agent = (name, colour, status, body) => `#!/bin/bash
case "$*" in "auth status"|"login status") echo '${status}'; exit;; esac
stty -echo; clear; printf '%b' "\\e[1;${colour}m${name}${OFF}  ${DIM}(scripted for this recording)${OFF}\\n\\n> "
IFS= read -r task; printf '%s\\n\\n' "$task"
${body}
printf '\\n> '; while read -r l; do :; done
`;
const commit = (file, text, message) => `printf '%b' "${text}" > ${file}; git -c user.name=demo -c user.email=demo@example.com commit -qam "${message}"`;
const ASK = `draw() { printf '\\e[s'; printf ' Bash command\\n\\n   npm test\\n\\n Do you want to proceed?\\n'; i=0; for o in Yes No; do [ $i = $at ] && printf ' \\xe2\\x9d\\xaf' || printf '  '; i=$((i+1)); printf ' %s. %s\\n' $i "$o"; done; }
at=0; draw; while IFS= read -rsn1 k; do case "$k" in $'\\e') read -rsn2 r;; '') break;; esac; done; printf '\\e[u\\e[J'`;

(async () => {
  const dirs = tempDirs();
  const home = path.join(dirs.base, "home"), bin = path.join(dirs.base, "bin"), shop = path.join(home, "shop"), frames = path.join(dirs.base, "frames");
  for (const d of [home, bin, shop, frames, path.join(shop, "src")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, ".bashrc"), "PS1='~/${PWD##*/} $ '\n");
  fs.writeFileSync(path.join(home, ".gitconfig"), "[user]\nname = Demo\nemail = demo@example.com\n[init]\ndefaultBranch = main\n");
  fs.writeFileSync(path.join(shop, "src/cart.js"), "let total;\n"); fs.writeFileSync(path.join(shop, "src/user.js"), "let user;\n");
  const git = (...a) => execFileSync("git", a, { cwd: shop, env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "A shop");
  fs.writeFileSync(path.join(bin, "claude"), agent("Claude Code", "38;5;173", '{"loggedIn": true}', `${say(["● Reading src/cart.js", `${DIM}  1 file${OFF}`, "● The total is undefined until something is added.", "● Editing src/cart.js", `${GREEN}  + let total = 0;${OFF}`], 0.7)}
${ASK}
${say(["● Tests pass."], 0.9)}
${commit("src/cart.js", "let total = 0;\\n", "The total of an empty cart is 0")}
${say(["● Fixed and committed."], 0.1)}`), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "codex"), agent("Codex", "36", "Logged in", `${say(["• Exploring src/user.js", "• Users need an e-mail address.", "• Editing src/user.js", `${GREEN}  + let user = { email: null };${OFF}`, "• Running npm test", "• All tests pass."], 1.5)}
${commit("src/user.js", "let user = { email: null };\\n", "Users have an e-mail address")}
${say(["• Done and committed."], 0.1)}`), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dirs.state, "maeve.conf"), "show-system = false\nshow-usage = false\nfont-size = 14\ndark-theme = \nshow-ci = false\n".replace("dark-theme = \n", ""));
  const { app, win } = await launch({ ...dirs, home, work: shop }, { MAEVE_WELCOME: "1", MAEVE_CLAUDE_HOOKS: "0", PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: "1" });
  win.setDefaultTimeout(15_000);
  let rolling = true, n = 0;
  const times = [];
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 680));
    await win.waitForSelector(".wc button >> text=Start 2 Agents");
    const film = (async () => {
      while (rolling) {
        times.push(Date.now());
        await win.screenshot({ path: path.join(frames, `${String(n++).padStart(5, "0")}.png`) });
        await sleep(Math.max(0, 125 - (Date.now() - times.at(-1))));
      }
      times.push(Date.now());
    })();
    const status = (vendor, value, color, icon) => win.evaluate(([v, value, color, icon]) => {
      const p = window.__maeve.allWs().flatMap((w) => w.panes).find((x) => x.vendors.includes(v));
      p.status[v] = { value, color, icon, priority: 100, owner: v };
    }, [vendor, value, color, icon]);
    const shows = (re) => win.waitForFunction((s) => window.__maeve.allWs().some((w) => new RegExp(s).test(w.panes[0].text())), re.source);
    await sleep(2500);
    await win.click(".wc button >> text=Start 2 Agents");
    await shows(/Codex/); await shows(/Claude Code/);
    await sleep(900);
    const give = async (branch, text) => {
      await win.evaluate((b) => window.__maeve.select(window.__maeve.allWs().find((w) => w.name === b)), branch);
      await sleep(400);
      for (const word of text.split(/(?<= )/)) { await win.evaluate((w) => { const p = window.__maeve.cur.focused; window.maeve.write(p.id, w); p.term.write(w); }, word); await sleep(90); }
      await sleep(300);
      await win.evaluate(() => { const p = window.__maeve.cur.focused; p.term.write("\r\x1b[2K> "); window.maeve.write(p.id, "\r"); });
    };
    await give("claude-1", "Fix the total of an empty cart"); await status("claude", "Running", "green", "spinner");
    await sleep(700);
    await give("codex-1", "Give users an e-mail address"); await status("codex", "Running", "green", "spinner");
    // Claude asks while Codex is in view: answered without going there
    await shows(/Do you want to proceed/); await status("claude", "Needs input", "orange", "!");
    await win.waitForFunction(() => window.__maeve.allWs().some((w) => w.panes[0].asking));
    await sleep(1500);
    await win.evaluate(() => window.__maeve.command("notifications"));
    await win.waitForSelector(".ask-option"); await sleep(1800);
    await win.click(".ask-option >> nth=0"); await status("claude", "Running", "green", "spinner");
    await sleep(700);
    await win.evaluate(() => window.__maeve.alerts.close());
    await shows(/Fixed and committed/); await status("claude", "Ready", "blue");
    await shows(/Done and committed/); await status("codex", "Ready", "blue");
    await sleep(700);
    await win.evaluate(() => window.__maeve.command("ready-to-land"));
    await win.waitForFunction(() => document.querySelectorAll(".ld-row.ready").length === 2);
    await sleep(2000);
    await win.click(".ld-row.ready >> nth=0 >> .ld-acts >> text=Land");
    await win.waitForSelector(".dlg .dlg-ok"); await sleep(1600);
    await win.click(".dlg .dlg-ok");
    await win.waitForSelector(".rv-sum >> text=Not pushed"); await sleep(2800);
    rolling = false;
    await film;
  } finally {
    rolling = false;
    await app.close();
  }
  const list = path.join(dirs.base, "list");
  fs.writeFileSync(list, times.slice(0, -1).map((t, i) => `file '${frames}/${String(i).padStart(5, "0")}.png'\nduration ${(times[i + 1] - t) / 1000}`).join("\n"));
  const out = path.join(__dirname, "..", "docs", "demo.gif");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-vf", "fps=8,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", out]);
  console.log(out, `${(fs.statSync(out).size / 1e6).toFixed(1)} MB, ${((times.at(-1) - times[0]) / 1000).toFixed(0)} s, frames in ${frames}`);
})().catch((e) => { console.error(e); process.exit(1); });
