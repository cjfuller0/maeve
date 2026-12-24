// Ready to Land and the second opinion, with stand-ins for the agents.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

test("branches land in order, after another vendor's agent has reviewed them", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  const repo = path.join(dirs.work, "shop");
  const bin = path.join(dirs.base, "fakes");
  fs.mkdirSync(repo); fs.mkdirSync(bin);
  const sh = (name, text) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
  sh("codex", `cat > ${dirs.base}/prompt; sleep 1; echo "cart.js:1  the total is wrong for an empty cart"`);
  // an agent that takes prompts, called what Maeve knows Claude by
  sh("claude", `while read -r line; do echo "$line" >> ${dirs.base}/told; done`);
  const env = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();
  const write = (d, f, s) => fs.writeFileSync(path.join(d, f), s);
  git(repo, "init", "-q", "-b", "main");
  write(repo, "cart.js", "let total;\n"); write(repo, "user.js", "let user;\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "0");
  const at = {};
  for (const [b, f, s] of [["fix-total", "cart.js", "let total = 0;\n"], ["currency", "cart.js", "let total = '£0';\nlet more;\n"], ["login", "user.js", "let user = null;\n"]]) {
    at[b] = path.join(dirs.work, b);
    git(repo, "worktree", "add", "-q", "-b", b, at[b]);
    write(at[b], f, s);
    git(at[b], "commit", "-qam", b);
  }
  write(at.login, "new.js", "x\n");

  const { app, win } = await launch(dirs, { ...env, PATH: `${bin}:${process.env.PATH}` });
  win.setDefaultTimeout(12_000);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
    await waitForText(win, /\$ /);
    await win.evaluate((at) => {
      const a = window.__maeve;
      for (const [name, cwd] of Object.entries(at)) a.newWorkspace({ name, cwd, root: true, run: name === "login" ? null : "claude", select: false });
    }, at);
    await win.waitForFunction(() => window.__maeve.allWs().filter((ws) => ws.panes[0].vendors.includes("claude") && ws.panes[0].cwd().includes(ws.name)).length === 2);
    await win.evaluate(() => window.__maeve.command("ready-to-land"));
    const rows = () => win.$$eval(".ld-row", (all) => all.map((r) => [r.querySelector(".ld-name").textContent, r.classList[1]]));
    await win.waitForFunction(() => document.querySelectorAll(".ld-row.ready").length === 2 && document.querySelector(".ld-row.uncommitted"));
    assert.deepEqual(await rows(), [["fix-total", "ready"], ["currency", "ready"], ["login", "uncommitted"]]);
    assert.match(await win.textContent(".ld-row.ready .ld-clash"), /Doesn't go together with currency: both change cart\.js/);
    await win.screenshot({ path: path.join(dirs.base, "land.png") });
    console.log("screenshot:", path.join(dirs.base, "land.png"));

    // the same from a terminal
    const cli = (...a) => new Promise((resolve) => execFile(path.join(dirs.run, "bin", "maeve"), a, { env: { ...process.env, MAEVE_SOCKET: path.join(dirs.run, "maeve.sock") } }, (e, out, err) => resolve(out || err)));
    assert.deepEqual(JSON.parse(await cli("ready", "--json")).map((b) => [b.branch, b.state]), await rows());

    // Codex reviews what Claude made, and Claude is told
    await win.click('.ld-row:has-text("fix-total") >> text=Second Opinion');
    await win.waitForSelector(".ld-op >> text=Codex is reviewing");
    await win.click('.ld-row:has-text("fix-total") >> text=Codex\'s Review');
    await win.waitForSelector(".rv-optext >> text=empty cart");
    assert.match(fs.readFileSync(path.join(dirs.base, "prompt"), "utf8"), /\+let total = 0;/);
    await win.screenshot({ path: path.join(dirs.base, "opinion.png") });
    console.log("screenshot:", path.join(dirs.base, "opinion.png"));
    await win.click(".rv-opinion >> text=Send to Claude");
    const told = path.join(dirs.base, "told");
    for (let i = 0; i < 50 && !(fs.existsSync(told) && /empty cart/.test(fs.readFileSync(told, "utf8"))); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(fs.readFileSync(told, "utf8"), /Codex reviewed your changes[\s\S]*empty cart/);

    // land the first; the other one conflicts then
    await win.evaluate(() => window.__maeve.command("ready-to-land"));
    await win.click('.ld-row.ready:has(.ld-name:text-is("fix-total")) >> .ld-acts >> text=Land');
    await win.waitForSelector(".dlg >> text=nothing is pushed");
    await win.click(".dlg .dlg-ok");
    await win.waitForSelector('.ld-row.conflict:has(.ld-name:text-is("currency"))');
    assert.equal(fs.readFileSync(path.join(repo, "cart.js"), "utf8"), "let total = 0;\n");
    assert.equal(git(repo, "log", "-1", "--format=%s"), "Merge branch 'fix-total'");
    await win.click('.ld-row.conflict >> text=Ask to Resolve');
    for (let i = 0; i < 50 && !/no longer merges into main/.test(fs.readFileSync(told, "utf8")); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(fs.readFileSync(told, "utf8"), /no longer merges into main: cart\.js/);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
});
