const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

const SSHD = ["/usr/sbin/sshd", "/usr/bin/sshd"].find((f) => fs.existsSync(f));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A real sshd of our own, for this user, on a free port; and an ssh that only knows it. */
async function server(base) {
  const d = path.join(base, "sshd");
  const there = path.join(base, "there");
  fs.mkdirSync(d, { mode: 0o700 });
  fs.mkdirSync(there);
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const keygen = (f, pass) => execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", pass, "-f", path.join(d, f)]);
  keygen("host", "");
  keygen("me", "open sesame");
  fs.copyFileSync(path.join(d, "me.pub"), path.join(d, "authorized"));
  fs.writeFileSync(path.join(d, "sshd_config"), `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${d}/host\nPidFile ${d}/pid\nAuthorizedKeysFile ${d}/authorized
StrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nSetEnv MAEVE_REMOTE_DIR=${there} HOME=${there}\n`);
  fs.writeFileSync(path.join(d, "ssh_config"), `Host box\n HostName 127.0.0.1\n Port ${port}\n User ${os.userInfo().username}\n IdentityFile ${d}/me\n IdentitiesOnly yes\n IdentityAgent none\n UserKnownHostsFile ${d}/known\n GlobalKnownHostsFile /dev/null\n`);
  const ssh = path.join(d, "ssh");
  fs.writeFileSync(ssh, `#!/bin/sh\nexec ssh -F ${d}/ssh_config "$@"\n`, { mode: 0o700 });
  let proc;
  const start = async () => {
    proc = spawn(SSHD, ["-D", "-e", "-f", path.join(d, "sshd_config")], { stdio: ["ignore", "ignore", fs.openSync(path.join(d, "log"), "a")] });
    await sleep(400);
    assert.equal(proc.exitCode, null, fs.readFileSync(path.join(d, "log"), "utf8"));
  };
  await start();
  // the connections too: each has a process of its own, below sshd
  const stop = () => {
    const all = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
    const mine = [proc.pid];
    for (const p of mine) mine.push(...all.filter(([, pp]) => pp === p).map(([pid]) => pid));
    for (const p of mine) try { process.kill(p, "SIGKILL"); } catch { /* gone */ }
  };
  return { ssh, there, start, stop };
}

test("an ssh workspace: asks, runs, survives drops and quits, localhost and files", { timeout: 180_000, skip: !SSHD && "no sshd here" }, async () => {
  const dirs = tempDirs();
  const s = await server(dirs.base);
  dirs.home = path.join(dirs.base, "home");
  fs.mkdirSync(dirs.home);
  try {
    let { app, win } = await launch(dirs, { MAEVE_SSH: s.ssh });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
    await waitForText(win, /\$ /);
    await win.evaluate(() => { window.__maeve.newWorkspace({ ssh: "box", name: "Box" }); });
    // unknown host, then the key's passphrase
    await win.waitForSelector(".dlg >> text=authenticity of host", { timeout: 20_000 });
    await win.click(".dlg-ok");
    await win.waitForSelector(".dlg-input[type=password]", { timeout: 20_000 });
    await win.fill(".dlg-input", "open sesame");
    await win.screenshot({ path: path.join(dirs.base, "ask.png") });
    await win.press(".dlg-input", "Enter");
    await win.waitForFunction(() => window.__maeve.links.get("box")?.state === "connected", null, { timeout: 20_000 });
    await waitForText(win, /[$#%>] ?$/m);
    const pane = await win.evaluate(() => window.__maeve.cur.focused.id);

    // it is over there: ssh's own variables, a folder and what runs in it
    await type(win, `cd ${s.there} && echo "conn:\${SSH_CONNECTION%% *} surf:$MAEVE_SURFACE; $(command -v maeve claude | wc -l)"\r`);
    await waitForText(win, new RegExp(`conn:127\\.0\\.0\\.1 surf:${pane}; +2`));
    // the rest of what is known of a server comes from its /proc
    if (process.platform === "darwin") return await app.close();
    fs.writeFileSync(path.join(s.there, "index.html"), "<title>Served</title>from the server");
    await type(win, "python3 -m http.server --bind 127.0.0.1 0\r");
    const port = +(await waitForText(win, /port (\d+)/)).match(/port (\d+)/)[1];
    await win.waitForFunction((p) => window.__maeve.cur.ports.some((x) => x.port === p && x.name === "http.server"), port, { timeout: 15_000 });
    assert.equal(await win.evaluate(() => window.__maeve.cur.focused.cwd()), s.there);
    // a page through the proxy, not from here: sshd's process is who connects
    await win.click(".ws-port");
    await win.waitForFunction(() => window.__maeve.cur.panes.find((p) => p.kind === "browser")?.title === "Served", null, { timeout: 15_000 });
    assert.match(await win.evaluate(() => window.__maeve.cur.panes.find((p) => p.kind === "browser").view.getAttribute("partition")), /^persist:ssh-box$/);
    await win.evaluate((id) => window.maeve.write(id, "\x03"), pane);

    // its computer's load, named, and this one's beside it
    await win.waitForFunction(() => /remote.*CPU.*(core|thread).*%.*This computer.*CPU \d+%/s.test(document.querySelector(".sys").textContent), null, { timeout: 15_000 });
    assert.equal(await win.evaluate(() => document.querySelector(".ws-row.selected .ws-place").textContent), "⇅ box");
    // Claude's hooks come through, and only what a server may say does
    const there = (cmd) => win.evaluate(([id, c]) => window.maeve.write(id, `${c}\r`), [pane, cmd]);
    const hook = (o) => there(`echo '${JSON.stringify(o)}' | maeve claude-hook`);
    await there("bash -c 'exec -a claude sleep 60' &");
    await hook({ hook_event_name: "Notification", session_id: "0b0b0b0b-1111-4222-8333-444444444444", message: "May I?", transcript_path: "/etc/passwd" });
    await win.waitForFunction((id) => window.__maeve.panesById.get(id).status.claude?.value === "Needs input", pane, { timeout: 15_000 });
    await hook({ hook_event_name: "Stop", session_id: "0b0b0b0b-1111-4222-8333-444444444444", last_assistant_message: "All done", transcript_path: "/etc/passwd" });
    await win.waitForFunction((id) => window.__maeve.panesById.get(id).ws.note === "All done", pane);
    assert.equal(await win.evaluate((id) => window.__maeve.panesById.get(id).claude, pane), "0b0b0b0b-1111-4222-8333-444444444444");
    await hook({ hook_event_name: "SessionEnd", session_id: "0b0b0b0b-1111-4222-8333-444444444444", reason: "prompt_input_exit" });
    await win.waitForFunction((id) => !window.__maeve.panesById.get(id).claude, pane);
    await there("maeve set-status build passing; maeve new x; kill %1");
    await win.waitForFunction((id) => window.__maeve.panesById.get(id).status.build?.value === "passing", pane, { timeout: 15_000 });
    await win.waitForFunction((id) => /On a server, maeve has/.test(window.__maeve.panesById.get(id).text(200)), pane);
    // its changes, and a branch in a folder of its own
    await there("clear; git init -q repo && cd repo && git -c user.name=a -c user.email=a@b commit -q --allow-empty -m x && echo hi > new.txt; clear");
    await win.waitForFunction((d) => window.__maeve.cur.panes[0].cwd() === d, path.join(s.there, "repo"), { timeout: 15_000 });
    await win.evaluate(() => window.__maeve.reviewChanges());
    await win.waitForSelector(".rv-name >> text=new.txt", { timeout: 15_000 });
    await win.screenshot({ path: path.join(dirs.base, "review.png") });
    await win.evaluate(() => window.__maeve.cur.panes.find((p) => p.kind === "review").hangup());
    const tree = await win.evaluate(([d]) => window.__maeve.openWorktree("side", d, { parent: window.__maeve.cur, select: false }).then((r) => [r.path, r.ws.ssh]), [path.join(s.there, "repo")]);
    assert.deepEqual(tree, [path.join(s.there, "repo.worktrees", "side"), "box"]);

    // work goes there and back, uncommitted files too
    const src = path.join(dirs.home, "code", "proj");
    fs.mkdirSync(path.dirname(src));
    execFileSync("sh", ["-c", `git init -q "$0" && cd "$0" && git checkout -q -b topic && echo 1 > a && echo secret > .env && echo .env > .gitignore && git add a .gitignore && git -c user.name=a -c user.email=a@b commit -qm x && echo 2 > a && echo new > b`, src]);
    const sent = await win.evaluate((d) => window.maeve.sendWork(d, "box"), src);
    assert.ok(sent.ok, sent.error);
    assert.deepEqual(sent.ok, { path: path.join(s.there, "code", "proj"), branch: "topic" });
    assert.deepEqual(["a", "b"].map((f) => fs.readFileSync(path.join(sent.ok.path, f), "utf8")), ["2\n", "new\n"]);
    assert.ok(!fs.existsSync(path.join(sent.ok.path, ".env")));
    assert.match(execFileSync("git", ["-C", sent.ok.path, "status", "--porcelain"], { encoding: "utf8" }), /^ M a\n\?\? b\n$/);
    assert.match((await win.evaluate((d) => window.maeve.sendWork(d, "box"), src)).error, /changes that aren't committed/);
    execFileSync("git", ["-C", sent.ok.path, "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qam", "there"]);
    const get = () => win.evaluate((d) => window.maeve.fetchWork(d, "box"), sent.ok.path);
    assert.match((await get()).error, /changes that aren't committed/);
    execFileSync("git", ["-C", src, "stash", "-qu"]);
    assert.deepEqual((await get()).ok, { path: src, branch: "topic" });
    assert.equal(execFileSync("git", ["-C", src, "log", "-1", "--format=%s"], { encoding: "utf8" }), "there\n");
    assert.equal(fs.readFileSync(path.join(src, "b"), "utf8"), "new\n");
    assert.equal(fs.readFileSync(path.join(src, ".env"), "utf8"), "secret\n");

    // a file goes there first
    const big = path.join(dirs.base, "a picture.png");
    fs.writeFileSync(big, Buffer.alloc(700_001, "maeve"));
    const up = await win.evaluate(([id, f]) => window.maeve.upload(id, f), [pane, big]);
    assert.ok(up.ok?.startsWith(path.join(s.there, "files")), JSON.stringify(up));
    assert.ok(fs.readFileSync(up.ok).equals(fs.readFileSync(big)));
    assert.match((await win.evaluate(([id, f]) => window.maeve.upload(id, f), [pane, dirs.base])).error, /not folders/);

    // the connection drops: the program goes on, and nothing of its output is lost or doubled
    const text = () => win.evaluate((id) => window.__maeve.panesById.get(id).text(2000), pane);
    await win.evaluate((id) => window.maeve.write(id, "clear; for i in $(seq 1 60); do echo line-$i-é; sleep 0.1; done\r"), pane);
    await win.waitForFunction((id) => /line-10-/.test(window.__maeve.panesById.get(id).text(2000)), pane);
    s.stop();
    await win.waitForFunction((id) => window.__maeve.panesById.get(id).$link, pane, { timeout: 20_000 });
    await win.screenshot({ path: path.join(dirs.base, "down.png") });
    await sleep(3000);
    await s.start();
    await win.evaluate(() => window.maeve.remoteRetry("box"));
    await win.waitForSelector(".dlg-input[type=password]", { timeout: 40_000 });
    await win.fill(".dlg-input", "open sesame");
    await win.press(".dlg-input", "Enter");
    await win.waitForFunction((id) => /line-60-/.test(window.__maeve.panesById.get(id).text(2000)), pane, { timeout: 30_000 });
    assert.deepEqual([...(await text()).matchAll(/^line-(\d+)-é$/gm)].map((m) => +m[1]), Array.from({ length: 60 }, (_, i) => i + 1));

    // quit, and come back to the same shell
    await win.evaluate((id) => window.maeve.write(id, "kept=yes\r"), pane);
    await sleep(500);
    await app.close();
    ({ app, win } = await launch(dirs, { MAEVE_SSH: s.ssh }));
    await win.waitForSelector(".dlg-input[type=password]", { timeout: 20_000 });
    await win.fill(".dlg-input", "open sesame");
    await win.press(".dlg-input", "Enter");
    await win.waitForFunction((id) => /line-60-/.test(window.__maeve.panesById.get(id)?.text(2000)), pane, { timeout: 20_000 });
    // what it showed is there at once, from this computer; then the server's own, in its place
    await win.waitForFunction(() => window.__maeve.links.get("box")?.state === "connected", null, { timeout: 20_000 });
    await win.waitForFunction((id) => !/before the restart/.test(window.__maeve.panesById.get(id).text(2000)), pane, { timeout: 10_000 });
    assert.equal([...(await text()).matchAll(/^line-60-é$/gm)].length, 1);
    await win.evaluate((id) => window.maeve.write(id, "echo kept:$kept\r"), pane);
    await win.waitForFunction((id) => /kept:yes/.test(window.__maeve.panesById.get(id)?.text(2000)), pane);
    await win.screenshot({ path: path.join(dirs.base, "back.png") });
    console.log("screenshots:", dirs.base);
    // and it ends when it is told to
    await win.evaluate((id) => window.maeve.write(id, "exit\r"), pane);
    await win.waitForFunction((id) => !window.__maeve.panesById.has(id), pane);
    await app.close();
  } finally {
    s.stop();
    for (const l of execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,args="], { encoding: "utf8" }).split("\n")) {
      const m = l.match(/^\s*(\d+)\s+\d+\s+python3 -u -c import sys; r = sys\.stdin/);
      if (m && fs.existsSync(`/proc/${m[1]}/environ`) && fs.readFileSync(`/proc/${m[1]}/environ`, "latin1").includes(`MAEVE_REMOTE_DIR=${s.there}`)) process.kill(+m[1]);
    }
  }
});
