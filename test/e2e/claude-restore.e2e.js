// Restoring a real Claude Code conversation across quit and relaunch. Needs claude on
// PATH and an existing session id with a transcript:
//   MAEVE_E2E_CLAUDE_SID=<uuid> npm run test:e2e
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { launch, tempDirs } = require("./harness");

const SID = process.env.MAEVE_E2E_CLAUDE_SID;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** argv of every claude process started from this Maeve's panes. */
function claudeArgsUnder(mainPid) {
  const ps = execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,args="], { encoding: "utf8" });
  const procs = ps.split("\n").map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], args: m[3] }));
  const mine = new Set([mainPid]);
  for (let changed = true; changed;) {
    changed = false;
    for (const p of procs) if (mine.has(p.ppid) && !mine.has(p.pid)) { mine.add(p.pid); changed = true; }
  }
  return procs.filter((p) => mine.has(p.pid) && /\/claude(\s|$)/.test(p.args.split(" --settings")[0])).map((p) => p.args.replace(/--settings \{.*\}\}\s?/, "--settings {…} "));
}

test("a pane with a Claude conversation resumes it, across two restarts", { skip: !SID && "set MAEVE_E2E_CLAUDE_SID", timeout: 120_000 }, async () => {
  const dirs = tempDirs();
  fs.writeFileSync(path.join(dirs.state, "session.json"), JSON.stringify({
    version: 1, selected: 0, groups: [{ name: null, color: "blue", collapsed: false, workspaces: [
      { name: "agent", layout: { cwd: dirs.work, id: "aaaaaaaaaaaa", claude: SID } },
      { name: "shell", layout: { cwd: dirs.work, id: "cccccccccccc" } },
    ] }],
  }));
  for (let round = 1; round <= 2; round++) {
    const { app, win } = await launch(dirs);
    const mainPid = await app.evaluate(() => process.pid);
    let args = [];
    for (let i = 0; i < 60 && !args.length; i++) {
      await sleep(250);
      args = claudeArgsUnder(mainPid);
    }
    console.log(`round ${round}:`, args);
    assert.ok(args.some((a) => a.includes(`--resume ${SID}`)), `round ${round}: claude was not resumed`);
    // the resumed claude's hooks reach this Maeve: its pane shows a Claude status with the logo
    await win.waitForFunction(() => !!document.querySelector(".ws-row .pill .vendor-icon[title='Claude']"), null, { timeout: 20_000 });
    await app.close();
    const saved = JSON.parse(fs.readFileSync(path.join(dirs.state, "session.json"), "utf8"));
    assert.equal(saved.groups[0].workspaces[0].layout.claude, SID, `round ${round}: the session id was not kept`);
    assert.equal(saved.groups[0].workspaces[1].layout.claude, undefined);
    await sleep(1500); // let the old claude exit before the next round
  }
});
