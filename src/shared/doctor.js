// What Maeve works with on this computer, whether it is ready, and what to do if it isn't:
// for `maeve doctor` and the first screen. Only looks; nothing is sent or changed.
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

/** A program's path. An app started from the desktop often has a shorter PATH than a shell. */
function find(name, env = process.env, home = os.homedir()) {
  const own = [".local/bin", ".bun/bin", ".npm-global/bin", ".claude/local", ".opencode/bin"].map((d) => path.join(home, d));
  for (const d of [...(env.PATH || "").split(":").filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", ...own]) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* next */
    }
  }
  return null;
}

/** {code, out}: whatever happens. */
const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 12_000, maxBuffer: 4 << 20, env: { ...process.env, NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" } },
    (e, out, err) => resolve({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, out: `${out}${err}`, slow: !!e?.killed })).stdin.end();
});

const AGENTS = [
  { id: "claude", label: "Claude Code", bin: "claude", get: "npm install -g @anthropic-ai/claude-code" },
  { id: "codex", label: "Codex", bin: "codex", get: "npm install -g @openai/codex" },
  { id: "gemini", label: "Gemini", bin: "gemini", get: "npm install -g @google/gemini-cli" },
  { id: "opencode", label: "OpenCode", bin: "opencode", get: "npm install -g opencode-ai" },
  { id: "cursor", label: "Cursor", bin: "cursor-agent", get: null },
  { id: "copilot", label: "Copilot", bin: "copilot", get: "npm install -g @github/copilot" },
];

const DAY = 86_400_000;

/** Is it signed in? {state, text, fix}. Those that can't say are taken to be. */
async function signedIn(id, file, { run, home, env, now }) {
  if (id === "claude") {
    const r = await run(file, ["auth", "status"]);
    if (/"loggedIn":\s*false/.test(r.out)) return { state: "warn", text: "not signed in", fix: "claude auth login" };
  }
  if (id === "codex") {
    const r = await run(file, ["login", "status"]);
    if (/not logged in/i.test(r.out)) return { state: "warn", text: "not signed in", fix: "codex login" };
    // it says it is long after that stopped being true: a sign-in that is used is renewed every few days
    try {
      const a = JSON.parse(fs.readFileSync(path.join(env.CODEX_HOME || path.join(home, ".codex"), "auth.json"), "utf8"));
      const days = Math.floor((now - Date.parse(a.last_refresh)) / DAY);
      if (a.tokens && !a.OPENAI_API_KEY && days > 30) return { state: "warn", text: `its sign-in was last renewed ${days} days ago and has probably expired`, fix: "codex logout && codex login" };
    } catch {
      /* kept elsewhere, in the system's keyring say */
    }
  }
  return { state: "ok", text: "ready", fix: null };
}

const version = (text) => text.match(/(\d+)\.(\d+)(\.\d+)?/);

/** [{id, label, kind: "agent" | "tool", state: "ok" | "warn" | "bad" | "off", text, fix}]. off: not there, and that is fine. */
async function examine(deps = {}) {
  const d = { run, find, home: os.homedir(), env: process.env, now: Date.now(), platform: process.platform, ...deps };
  const at = (bin) => d.find(bin, d.env, d.home);
  const agents = AGENTS.map(async ({ id, label, bin, get }) => {
    const file = at(bin);
    if (!file) return { id, label, kind: "agent", state: "off", text: "not installed", fix: get, bin };
    return { id, label, kind: "agent", bin, ...await signedIn(id, file, d) };
  });
  const git = async () => {
    const tool = { id: "git", label: "git", kind: "tool" };
    const file = at("git");
    const v = file && version((await d.run(file, ["--version"])).out);
    if (!v) return [{ ...tool, state: "bad", text: "not installed: branches, worktrees and reviews need it", fix: d.platform === "darwin" ? "xcode-select --install" : null }];
    const old = +v[1] < 2 || (+v[1] === 2 && +v[2] < 38);
    const who = await d.run(file, ["config", "--get", "user.email"]);
    return [old ? { ...tool, state: "warn", text: `${v[0]} is too old for Ready to Land, which needs 2.38`, fix: null } : { ...tool, state: "ok", text: v[0], fix: null },
      ...(who.out.trim() ? [] : [{ id: "git-name", label: "git identity", kind: "tool", state: "warn", text: "git doesn't know your name, so nothing can be committed", fix: 'git config --global user.name "You" && git config --global user.email you@example.com' }])];
  };
  const gh = async () => {
    const tool = { id: "gh", label: "GitHub CLI", kind: "tool" };
    const file = at("gh");
    if (!file) return { ...tool, state: "off", text: "not installed: it shows pull requests and CI", fix: d.platform === "darwin" ? "brew install gh" : null };
    return (await d.run(file, ["auth", "status"])).code ? { ...tool, state: "warn", text: "not signed in: no pull requests and CI", fix: "gh auth login" } : { ...tool, state: "ok", text: "signed in", fix: null };
  };
  const tailscale = async () => {
    const tool = { id: "tailscale", label: "Tailscale", kind: "tool" };
    const file = at("tailscale") || (d.platform === "darwin" ? d.find("Tailscale", { PATH: "/Applications/Tailscale.app/Contents/MacOS" }, d.home) : null);
    if (!file) return { ...tool, state: "off", text: "not installed: only for using Maeve from a phone, encrypted", fix: null };
    const up = /"BackendState":\s*"Running"/.test((await d.run(file, ["status", "--json"])).out);
    return up ? { ...tool, state: "ok", text: "connected", fix: null } : { ...tool, state: "off", text: "not connected: only for using Maeve from a phone", fix: "tailscale up" };
  };
  const all = (await Promise.all([...agents, git(), gh(), tailscale()])).flat();
  if (!all.some((x) => x.kind === "agent" && x.state !== "off")) all.unshift({ id: "agents", label: "Agents", kind: "tool", state: "bad", text: "none is installed: Maeve runs them, but doesn't bring any", fix: AGENTS[0].get });
  return all;
}

const MARKS = { ok: "✓", warn: "!", bad: "✗", off: "–" };

/** The same as text. */
function report(all) {
  const wide = Math.max(...all.map((x) => x.label.length));
  const lines = (kind) => all.filter((x) => x.kind === kind).map((x) => `  ${MARKS[x.state]} ${x.label.padEnd(wide)}  ${x.text}${x.fix && x.state !== "off" ? `\n    ${" ".repeat(wide)}  → ${x.fix}` : ""}`);
  const n = all.filter((x) => ["warn", "bad"].includes(x.state)).length;
  return ["Agents", ...lines("agent"), "", "Tools", ...lines("tool"), "", n ? `${n} thing${n === 1 ? "" : "s"} to look at.` : "All good."].join("\n");
}

module.exports = { examine, report, find };
