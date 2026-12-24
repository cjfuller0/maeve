// Records docs/demo.gif, the picture at the top of the README: the real app, with scripted
// stand-ins for the agents and for GitHub, in a home of its own so that nothing of yours is in it.
//   npm run build:renderer && node scripts/demo.js     (needs ffmpeg)
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs } = require("../test/e2e/harness");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OFF = "\\e[0m", DIM = "\\e[2m", ADD = "\\e[48;5;22m", DEL = "\\e[48;5;52m";
const say = (lines, wait) => lines.map((l) => `printf '%b\\n' "${l}"; sleep ${wait}`).join("\n");
const commit = (file, text, message) => `printf '%b' "${text}" > ${file}; git commit -qam "${message}"`;
// a question with a menu, gone once it is answered
const ASK = `at=0; printf '\\e[s'; printf '%b\\n' "" " \\e[1mRun a command?${OFF}" "" "   npm test" "" " Do you want to proceed?" " ❯ 1. Yes" "   2. Yes, and don't ask again for npm test" "   3. No"
while IFS= read -rsn1 k; do case "$k" in $'\\e') read -rsn2 r;; '') break;; esac; done; printf '\\e[u\\e[J'`;
const agent = ({ logo, name, model, colour, cases, turns }) => `#!/bin/bash
case "$*" in ${cases} esac
stty -echo; clear
box() { l=$(printf '─%.0s' $(seq 1 48)); printf '%b' "\\n${DIM}$l${OFF}\\n\\e[38;5;${colour}m❯${OFF} \\n${DIM}$l${OFF}\\n${DIM}  ${model}${OFF}\\e[2A\\r\\e[2C"; }
unbox() { printf '\\e[2A\\r\\e[J'; printf '%b\\n\\n' "\\e[48;5;237m ❯ $1 ${OFF}"; }
printf '%b\\n' "" " \\e[38;5;${colour}m${logo}${OFF}  \\e[1m${name}${OFF}" "    ${DIM}~/\${PWD##*/}${OFF}"
${turns.map(({ shown, does }) => `box; IFS= read -r task; while IFS= read -r -t 0.6 more; do :; done
unbox "${shown || "$task"}"
${does}`).join("\n")}
box; while read -r l; do :; done
`;

(async () => {
  const dirs = tempDirs();
  const at = (...p) => path.join(dirs.base, ...p);
  const home = at("home"), bin = at("bin"), shop = at("home", "shop"), frames = at("frames");
  const put = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode }); };
  fs.mkdirSync(frames);
  put(path.join(home, ".bashrc"), "PS1='\\[\\e[36m\\]~/${PWD##*/}\\[\\e[0m\\] $ '\n");
  put(path.join(home, ".gitconfig"), "[user]\nname = Demo\nemail = demo@example.com\n");
  put(path.join(shop, "src/cart.js"), "export let total;\n"); put(path.join(shop, "src/user.js"), "export const user = {};\n");
  put(path.join(shop, ".github/workflows/ci.yml"), "name: CI\n");
  const git = (...a) => execFileSync("git", a, { cwd: shop, env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "A shop");

  // some use of both, for the usage panel
  const now = Date.now();
  const hours = [...Array(150).keys()].filter((h) => ((h * 7) % 24) < 13);
  put(path.join(home, ".claude/projects/-shop/sample.jsonl"), hours.map((h) => JSON.stringify({ type: "assistant", timestamp: new Date(now - h * 3.6e6).toISOString(), requestId: `r${h}`, message: { id: `m${h}`, usage: { input_tokens: 20_000 + ((h * 7919) % 90_000), output_tokens: 9000 } } })).join("\n") + "\n");
  for (let d = 0; d < 6; d++) {
    const t = new Date(now - d * 864e5 - 36e5), two = (n) => String(n).padStart(2, "0");
    const total = { input_tokens: 300_000 + ((d * 104_729) % 500_000), cached_input_tokens: 0, output_tokens: 40_000 };
    put(path.join(home, ".codex/sessions", String(t.getFullYear()), two(t.getMonth() + 1), two(t.getDate()), `rollout-${d}.jsonl`), JSON.stringify({ timestamp: t.toISOString(), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: total, last_token_usage: total } } }) + "\n");
  }

  put(path.join(bin, "claude"), agent({
    logo: "✻", name: "Claude Code", model: "auto mode", colour: 173, cases: `"auth status") echo '{"loggedIn": true}'; exit;;`,
    turns: [{ does: `${say([`● \\e[1mRead${OFF}(src/cart.js)`, `  ${DIM}⎿  1 line${OFF}`, "", "● The total is undefined until something is added.", "", `● \\e[1mUpdate${OFF}(src/cart.js)`, `  ${DEL}  1 - export let total;     ${OFF}`, `  ${ADD}  1 + export let total = 0; ${OFF}`], 0.45)}
${ASK}
${say(["", `● \\e[1mBash${OFF}(npm test)`, `  ${DIM}⎿  12 passed${OFF}`], 0.7)}
${commit("src/cart.js", "export let total = 0;\\n", "The total of an empty cart is 0")}
${say(["", "● An empty cart now adds up to 0. Committed."], 0.1)}` }],
  }), 0o755);
  put(path.join(bin, "codex"), agent({
    logo: "◆", name: "Codex", model: "workspace write", colour: 80,
    cases: `"login status") echo 'Logged in'; exit;; exec*) cat > /dev/null; sleep 2.2; printf '%s\\n' 'The fix is right: an empty cart is now 0 instead of undefined.' '' '- src/cart.js:1: worth a test for a cart that is emptied again.' '' 'Nothing here should keep it from landing.'; exit;;`,
    turns: [
      { does: `${say([`• \\e[1mExplored${OFF}`, `  ${DIM}└ Read src/user.js${OFF}`, "", `• \\e[1mEdited${OFF} src/user.js`, `  ${DEL}  1 - export const user = {};              ${OFF}`, `  ${ADD}  1 + export const user = { email: null }; ${OFF}`, ""], 0.8)}
${commit("src/user.js", "export const user = { email: null };\\n", "Users have an e-mail address")}
${say(["• Users have an e-mail address now. Committed."], 0.1)}` },
      { shown: "CI failed for this branch: CI › test › Unit tests …", does: `${say([`• \\e[1mRan${OFF} npm test -- user`, `  ${DIM}└ not ok 7 - a new user has no address yet${OFF}`, "", "• The test expects an empty text, not null.", "", `• \\e[1mEdited${OFF} src/user.js`, `  ${DEL}  1 - export const user = { email: null }; ${OFF}`, `  ${ADD}  1 + export const user = { email: '' };   ${OFF}`, ""], 0.55)}
${commit("src/user.js", "export const user = { email: '' };\\n", "A new user has an empty address")}
${say(["• Fixed, and the tests pass here. Committed."], 0.1)}` },
    ],
  }), 0o755);
  // GitHub: the second branch's first commit fails there
  put(path.join(bin, "gh"), `#!/bin/bash
dir='${shop}'; sha=$(git -C "$dir" rev-parse codex-1 2>/dev/null); n=$(git -C "$dir" rev-list --count main..codex-1 2>/dev/null)
case "$*" in
  "pr view"*) echo "no pull requests found" >&2; exit 1;;
  pr*) echo '[]';;
  *--branch=codex-1*|*--commit=*)
    [ "$n" = 1 ] && s='"completed","conclusion":"failure"' || s='"in_progress","conclusion":""'
    echo '[{"databaseId":7,"workflowName":"CI","status":'"$s"',"headSha":"'$sha'","headBranch":"codex-1","event":"push","url":"https://github.com/demo/shop/actions/runs/7","createdAt":"2026-01-02"}]';;
  *--log-failed*) sleep 1; printf 'test\\tUnit tests\\t2026-01-02T03:04:05Z not ok 7 - a new user has no address yet\\n';;
  "run view"*) [ "$n" = 1 ] || { echo '{"jobs":[]}'; exit; }; echo '{"jobs":[{"databaseId":9,"name":"test","status":"completed","conclusion":"failure","steps":[{"name":"Unit tests","status":"completed","conclusion":"failure"}]}]}';;
  "auth status"*) exit 0;;
  *) echo '[]';;
esac
`, 0o755);
  put(path.join(dirs.state, "maeve.conf"), "theme = Northern Lights\nmatch-system = false\nfont-size = 14\nusage-period = 7d\nkeep-running = false\n");

  const { app, win } = await launch({ ...dirs, home, work: shop }, { MAEVE_WELCOME: "1", MAEVE_CLAUDE_HOOKS: "0", PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: "1" });
  win.setDefaultTimeout(25_000);
  let rolling = false, over = false, n = 0;
  const lengths = [];
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 780));
    await win.waitForSelector(".wc button >> text=Start 2 Agents");
    await win.evaluate(() => {
      const c = document.createElement("div");
      c.id = "caption";
      c.style.cssText = "position:fixed;left:calc(50% + 125px);bottom:26px;transform:translateX(-50%);z-index:999;padding:11px 20px;border-radius:11px;background:#0b0f14;color:#fff;border:1px solid #4a5a6a;font:600 19px system-ui,sans-serif;box-shadow:0 8px 30px #000a;white-space:nowrap;opacity:0";
      document.body.append(c);
    });
    const film = (async () => {
      while (!over) {
        const t = Date.now();
        if (rolling) await win.screenshot({ path: path.join(frames, `${String(n++).padStart(5, "0")}.png`) });
        await sleep(Math.max(5, 125 - (Date.now() - t)));
        if (lengths.length < n) lengths.push(rolling ? (Date.now() - t) / 1000 : 0.125);
      }
    })();
    const caption = (text) => win.evaluate((t) => { const c = document.getElementById("caption"); c.textContent = t; c.style.opacity = t ? 1 : 0; }, text);
    const status = (vendor, value, color, icon) => win.evaluate(([v, value, color, icon]) => {
      const p = window.__maeve.allWs().flatMap((w) => w.panes).find((x) => x.vendors.includes(v));
      p.status[v] = { value, color, icon, priority: 100, owner: v };
    }, [vendor, value, color, icon]);
    const works = (v) => status(v, "Running", "green", "spinner"), ready = (v) => status(v, "Ready", "blue");
    const shows = (re) => win.waitForFunction((s) => window.__maeve.allWs().some((w) => new RegExp(s).test(w.panes[0].text())), re.source);
    const go = (branch) => win.evaluate((b) => window.__maeve.select(window.__maeve.allWs().find((w) => w.name === b)), branch);
    /** Wait without the audience. */
    const cut = async (wait) => { rolling = false; await wait(); await sleep(300); rolling = true; };
    const give = async (branch, text) => {
      await go(branch);
      await sleep(450);
      for (const word of text.split(/(?<= )/)) { await win.evaluate((w) => { const p = window.__maeve.cur.focused; window.maeve.write(p.id, w); p.term.write(w); }, word); await sleep(85); }
      await sleep(250);
      await win.evaluate(() => window.maeve.write(window.__maeve.cur.focused.id, "\r"));
    };

    await sleep(1500); // the panels fill
    rolling = true;
    await caption("Pick your agents and a project"); await sleep(2300);
    await win.click(".wc button >> text=Start 2 Agents");
    await shows(/Codex/); await shows(/Claude Code/);
    await caption("Each works on a branch and in a folder of its own"); await sleep(900);
    await give("claude-1", "Fix the total of an empty cart"); await works("claude"); await sleep(1300);
    await give("codex-1", "Give users an e-mail address"); await works("codex");
    await shows(/Do you want to proceed/); await status("claude", "Needs input", "orange", "!");
    await win.waitForFunction(() => window.__maeve.allWs().some((w) => w.panes[0].asking));
    await caption("Claude asks something: answer it from anywhere"); await sleep(1300);
    await win.evaluate(() => window.__maeve.command("notifications"));
    await win.waitForSelector(".ask-option"); await sleep(1700);
    await win.click(".ask-option >> nth=0"); await works("claude"); await sleep(600);
    await win.evaluate(() => window.__maeve.alerts.close());
    await shows(/adds up to 0/); await ready("claude"); await shows(/address now/); await ready("codex");
    await sleep(500);
    await caption("What can be merged, and what is in the way?");
    await win.evaluate(() => window.__maeve.command("ready-to-land"));
    await cut(() => win.waitForSelector(".ld-row.failing >> text=CI failed"));
    await sleep(2300);
    await caption("CI failed: send what broke to the agent, from the log");
    await sleep(900);
    await win.click(".ld-row.failing >> text=Ask to Fix"); await sleep(400);
    await shows(/CI failed for this branch/); await works("codex");
    await shows(/pass here/); await ready("codex"); await sleep(1100);
    await caption("Have another vendor's agent check the work");
    await sleep(700);
    await win.click('.ld-row:has-text("claude-1") >> text=Second Opinion');
    await win.click('.ld-row:has-text("claude-1") >> text=Codex\'s Review');
    await win.waitForSelector(".rv-optext >> text=should keep it"); await sleep(2800);
    await win.evaluate(() => window.__maeve.command("ready-to-land"));
    await win.waitForSelector('.ld-row.ready:has-text("claude-1")');
    await caption("Then land it: merged here, pushed only by you"); await sleep(1100);
    await win.click('.ld-row.ready:has-text("claude-1") >> .ld-acts >> text=Land');
    await win.waitForSelector(".dlg .dlg-ok"); await sleep(1500);
    await win.click(".dlg .dlg-ok");
    await win.waitForSelector(".rv-sum >> text=Not pushed"); await sleep(2800);
    over = true;
    await film;
  } catch (e) {
    await win.screenshot({ path: at("stuck.png") }).catch(() => {});
    console.log("stuck:", at("stuck.png"));
    throw e;
  } finally {
    over = true;
    await app.close();
  }
  const list = at("list");
  fs.writeFileSync(list, lengths.map((s, i) => `file '${frames}/${String(i).padStart(5, "0")}.png'\nduration ${s}`).join("\n"));
  const out = path.join(__dirname, "..", "docs", "demo.gif");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-vf", "fps=8,scale=1100:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=200:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", out]);
  console.log(out, `${(fs.statSync(out).size / 1e6).toFixed(1)} MB, ${lengths.reduce((a, b) => a + b, 0).toFixed(0)} s`);
})().catch((e) => { console.error(e.message.slice(0, 600)); process.exit(1); });
