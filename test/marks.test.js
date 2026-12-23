const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const pty = require("node-pty");
const { Terminal } = require("@xterm/headless");
const { Marks } = require("../src/shared/marks");
const shell = require("../src/main/shell");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const which = (name) => process.env[`MAEVE_TEST_${name.toUpperCase()}`] || process.env.PATH.split(":").map((d) => path.join(d, name)).find((f) => fs.existsSync(f));

for (const [name, label] of [["bash", "bash"], ["bash", "bash32"], ["zsh", "zsh"], ["fish", "fish"]]) {
  // MAEVE_TEST_BASH32: an old bash like macOS has, without PS0
  const file = label === "bash32" ? process.env.MAEVE_TEST_BASH32 : which(name);
  test(`${label} says where commands begin and end`, { skip: !file && "not installed", timeout: 20_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-marks-"));
    const made = shell.install(path.join(dir, "int"));
    const integrationDir = typeof made === "string" ? made : path.join(dir, "int");
    if (label === "bash32") {
      // this computer's is written for its newer bash
      const rc = path.join(integrationDir, "bashrc");
      fs.writeFileSync(rc, fs.readFileSync(rc, "utf8").replaceAll("/etc/bash.bashrc", "/nonexistent"));
    }
    // a prompt of the user's own, made anew each time, with the exit code in it
    fs.writeFileSync(path.join(dir, ".bashrc"), 'PROMPT_COMMAND=\'PS1="b$? > "\'\n');
    fs.writeFileSync(path.join(dir, ".zshrc"), 'precmd() { PS1="b$? > " }\n');
    const env = { PATH: process.env.PATH, HOME: dir, TERM: "xterm-256color", LANG: "C.UTF-8", XDG_CONFIG_HOME: path.join(dir, "cfg"), XDG_DATA_HOME: path.join(dir, "data") };
    const spec = shell.spawnSpec(file, { integrationDir, binDir: path.join(dir, "bin"), login: false, env });
    const term = new Terminal({ cols: 60, rows: 12, allowProposedApi: true });
    const marks = new Marks(term);
    const p = pty.spawn(file, spec.args, { cols: 60, rows: 12, cwd: dir, env: spec.env });
    p.onData((d) => term.write(d));
    term.onData((d) => p.write(d)); // fish asks the terminal things
    const until = async (what, f) => {
      for (let i = 0; i < 150; i++) {
        if (f()) return;
        await sleep(40);
      }
      const b = term.buffer.active;
      assert.fail(`${what}; the screen:\n${Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).join("\n")}\n${JSON.stringify(marks.last())}`);
    };
    const run = async (line, f) => {
      p.write(`${line}\r`);
      await until(line, () => { const l = marks.last(); return l && !l.running && f(l); });
      await sleep(80);
    };
    try {
      await until("a prompt", () => marks.all.length && marks.all.at(-1).prompt);
      await sleep(300);
      await run("printf 'one\\ntwo\\n'", (l) => l.output === "one\ntwo" && l.code === 0);
      if (name !== "fish") assert.equal(marks.last().command, "printf 'one\\ntwo\\n'");
      await run("sh -c 'exit 3'", (l) => l.code === 3 && l.output === "");
      if (name !== "fish") await until("the prompt's own exit code", () => /b3 >/.test(term.buffer.active.getLine(term.buffer.active.baseY + term.buffer.active.cursorY).translateToString()));
      await run("seq 30", (l) => l.output.split("\n").length === 30);
      p.write("sleep 9\r");
      await until("running", () => marks.last().running);
      const before = marks.all.length;
      assert.ok(before >= 4);
      term.scrollToBottom();
      const at = marks.jump(-1);
      assert.ok(at < term.buffer.active.baseY, "scrolled up to a prompt");
      assert.equal(marks.at(term.buffer.active.viewportY).output.split("\n").length, 30);
    } finally {
      p.kill("SIGKILL");
      term.dispose();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}
