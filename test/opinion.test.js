const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Opinions, prompt, REVIEWERS } = require("../src/main/opinion");

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-")));
const fake = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };

test("a reviewer gets the diff, can only read, and its answer comes back", async () => {
  const codex = fake("codex", 'echo "$@" > args; cat > prompt; echo thinking >&2; printf "\\033[1ma.js:1\\033[0m breaks\\n"');
  const o = new Opinions((n) => (n === "codex" ? codex : null));
  assert.deepEqual(o.vendors(), ["codex"]);
  assert.equal(await o.ask("x", { vendor: "codex", dir, diff: "+bad", about: "a fix" }), "a.js:1 breaks");
  assert.match(fs.readFileSync(path.join(dir, "args"), "utf8"), /--sandbox read-only/);
  assert.match(fs.readFileSync(path.join(dir, "prompt"), "utf8"), /about: a fix[\s\S]*BEGIN CHANGES -----\n\+bad\n/);
  await assert.rejects(o.ask("x", { vendor: "claude", dir, diff: "" }), /not installed/);
  await assert.rejects(o.ask("x", { vendor: "constructor", dir, diff: "" }), /not installed/);
  assert.ok(!REVIEWERS.claude.join(" ").match(/Bash|Edit|Write/));
});

test("a reviewer that fails says why, one that is stopped stops with its children", async () => {
  const o = new Opinions(() => null);
  await assert.rejects(o.ask("x", { command: "echo 'not signed in' >&2; exit 1", dir, diff: "" }), /not signed in/);
  await assert.rejects(o.ask("x", { command: "true", dir, diff: "" }), /without an answer/);
  const t = Date.now();
  const slow = o.ask("x", { command: "sleep 20 & wait", dir, diff: "" });
  await assert.rejects(o.ask("x", { command: "true", dir, diff: "" }), /running there already/);
  o.stop("x");
  await assert.rejects(slow, /stopped/);
  assert.ok(Date.now() - t < 5000);
  assert.equal(await o.ask("x", { command: "pwd", diff: "" }).then((d) => fs.existsSync(d)), false, "a folder of its own, gone afterwards");
});

test("a long diff is cut, and it says so", () => {
  const p = prompt("x".repeat(500_000));
  assert.ok(p.length < 402_000);
  assert.match(p, /too long/);
});
