// The Jira tickets that agents' conversations are about, and how the tests they ran went, from
// their own logs. Read-only, and nothing is asked of Jira: a link is all it takes.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Tickets, readSite } = require("../shared/tickets");
const { TestRuns, testCommands } = require("../shared/tests");

const HEAD = 2 << 20; // of a long log, its start (what the user asked for)...
const TAIL = 6 << 20; // ...and its latest part
const JIRA = /jira|atlassian/i;
/** The Jira commands in a shell command: run, not just mentioned. */
const COMMAND = /(?:^|[\n;&|(]|\\n|":\s*"|-l?c",\s*")\s*((?:jira|acli jira)\s+(?:issue|epic|sprint|view|open|browse|edit|transition|comment|workitem)\b[^\n;&|]*)/g;
const jiraCommands = (text) => [...String(text || "")
  .replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[^]*?\n\s*\1\b/g, "") // what is written to a file isn't run
  .matchAll(COMMAND)].map((m) => m[1]).join("\n");

const plain = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (typeof c === "string" ? c : c?.text || "")).join("\n") : "");
/** Without what Claude Code adds to a prompt: a project's own notes can name any ticket. */
const typed = (text) => text.replace(/<(system-reminder|local-command-stdout)>[^]*?<\/\1>/g, "");

/** The command in a Codex tool call: {cmd} or {command: ["bash", "-lc", "..."]}. */
function codexCommand(args) {
  try {
    const { cmd, command } = JSON.parse(args);
    const c = cmd ?? command;
    return Array.isArray(c) ? String(c[c.length - 1] || "") : String(c || "");
  } catch {
    return "";
  }
}

/** {output, code} of a Codex tool call: newer ones say it in words, older ones in JSON. */
function codexResult(text) {
  try {
    const d = JSON.parse(text);
    if (typeof d?.output === "string") return { output: d.output, code: d.metadata?.exit_code ?? null };
  } catch {
    /* words */
  }
  const code = text.match(/^(?:Process exited with code|Exit code:?) (-?\d+)/m)?.[1];
  return { output: text, code: code === undefined ? null : +code };
}

/** One line of a log -> what it says: calls say(text, rank), answer(text) for Jira tools and
 * ran(command, output, code, time) for tests. */
function readLine(line, tools, say, answer, tests = new Map(), ran = () => {}) {
  if (!/[A-Z0-9_]-\d|jira|atlassian|tool_use|function_call/i.test(line)) return;
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    return; // cut off
  }
  if (d.isMeta || d.isSidechain || d.isCompactSummary) return;
  const finish = (id, output, code) => {
    const command = tests.get(id);
    if (!command) return;
    tests.delete(id);
    ran(command, output, code, Date.parse(d.timestamp) || 0);
  };
  // Claude Code
  if (d.type === "user") {
    const { content } = d.message || {};
    if (typeof content === "string") return say(typed(content), 3);
    for (const c of content || []) {
      if (c.type === "text") say(typed(c.text || ""), 3);
      else if (c.type === "tool_result") {
        const text = plain(c.content);
        // no: denied, or still going in the background
        const code = !c.is_error ? 0 : text.match(/^(?:Error: )?Exit code (\d+)/)?.[1];
        if (tests.has(c.tool_use_id) && (code === undefined || /^Command (?:running|was moved)/.test(text))) tests.delete(c.tool_use_id);
        finish(c.tool_use_id, text, Number(code));
        if (tools.delete(c.tool_use_id)) answer(text);
      }
    }
  } else if (d.type === "assistant") {
    for (const c of d.message?.content || []) {
      if (c.type === "text") say(c.text || "", 1);
      else if (c.type === "tool_use" && (JIRA.test(c.name) || c.name === "Bash")) {
        const asked = c.name === "Bash" ? jiraCommands(c.input?.command) : `jira ${Object.values(c.input || {}).filter((v) => typeof v === "string").join(" ")}`;
        if (c.name === "Bash" && testCommands(c.input?.command).length) tests.set(c.id, c.input.command);
        if (!asked) continue;
        tools.add(c.id);
        say(asked, 3);
      }
    }
  } else if (d.type === "event_msg") { // Codex
    const p = d.payload || {};
    if (p.type === "user_message") say(typed(plain(p.message)), 3);
    else if (p.type === "agent_message") say(plain(p.message), 1);
  } else if (d.type === "response_item") {
    const p = d.payload || {};
    const asked = p.type !== "function_call" ? "" : JIRA.test(`${p.namespace || ""} ${p.name}`) ? `jira ${p.arguments || ""}` : jiraCommands(p.arguments);
    if (p.type === "function_call" && testCommands(codexCommand(p.arguments)).length) tests.set(p.call_id, codexCommand(p.arguments));
    if (p.type === "function_call_output" && tests.has(p.call_id)) {
      const { output, code } = codexResult(plain(p.output?.content || p.output));
      if (code === null) tests.delete(p.call_id);
      else finish(p.call_id, output, code);
    }
    if (asked) {
      tools.add(p.call_id);
      say(asked, 3);
    } else if (p.type === "function_call_output" && tools.delete(p.call_id)) answer(plain(p.output?.content || p.output));
  }
}

/** Where the user's Jira is, as their other tools have it: jira-cli, or the environment. */
function usualSite(home = os.homedir(), env = process.env) {
  for (const k of ["JIRA_URL", "JIRA_BASE_URL", "JIRA_SERVER", "JIRA_HOST", "ATLASSIAN_URL", "ATLASSIAN_SITE_URL"]) if (readSite(env[k])) return readSite(env[k]);
  for (const f of [".config/.jira/.config.yml", ".jira.d/config.yml"]) {
    try {
      const m = fs.readFileSync(path.join(home, f), "utf8").match(/^(?:server|endpoint)\s*:\s*["']?([^\s"']+)/m);
      if (readSite(m?.[1])) return readSite(m[1]);
    } catch {
      /* not used here */
    }
  }
  return null;
}

class TicketWatch {
  /** file: where to keep which project is on which Jira. */
  constructor(file, home = os.homedir()) {
    this.file = file;
    this.home = home;
    this.logs = new Map(); // conversation -> {offset, rest, tickets, tools}
    this.uses = new Map(); // window -> the conversations in its panes
    let known = {};
    try {
      known = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      /* the first time */
    }
    const projects = Object.fromEntries(Object.entries(known.projects || {}).filter(([k, v]) => /^[A-Z][A-Z0-9_]+$/.test(k) && readSite(v)));
    this.known = { site: readSite(known.site) || usualSite(home), projects };
    this.saved = JSON.stringify(this.known);
  }

  /** Claude Code's log of a session. */
  claudeLog(sid) {
    if (!/^[0-9a-f-]{8,64}$/i.test(sid || "")) return null;
    const root = path.join(this.home, ".claude", "projects");
    const had = this.logs.get(`claude:${sid}`)?.file;
    if (had) return had;
    try {
      return fs.readdirSync(root).map((d) => path.join(root, d, `${sid}.jsonl`)).find((f) => fs.existsSync(f)) || null;
    } catch {
      return null;
    }
  }

  async follow(key, file) {
    let st = this.logs.get(key);
    if (!st) this.logs.set(key, st = { file, offset: 0, rest: Buffer.alloc(0), tickets: new Tickets(this.known), tools: new Set(), tests: new Map(), runs: new TestRuns() });
    if (st.busy) return st.tickets;
    st.busy = true;
    let fd;
    try {
      fd = await fs.promises.open(file, "r");
      const { size } = await fd.stat();
      if (size < st.offset) Object.assign(st, { offset: 0, rest: Buffer.alloc(0) });
      while (st.offset < size) {
        // what failed before the part left out may have been put right in it
        if (st.offset === HEAD && size - st.offset > TAIL) Object.assign(st, { offset: size - TAIL, rest: Buffer.alloc(0), tests: new Map(), runs: new TestRuns() });
        const { bytesRead, buffer } = await fd.read(Buffer.alloc(Math.min(HEAD, size - st.offset)), 0, Math.min(HEAD, size - st.offset), st.offset);
        if (!bytesRead) break;
        st.offset += bytesRead;
        const all = Buffer.concat([st.rest, buffer.subarray(0, bytesRead)]);
        const end = all.lastIndexOf(10) + 1;
        st.rest = all.subarray(end);
        for (const line of all.toString("utf8", 0, end).split("\n")) {
          readLine(line, st.tools, (text, rank) => st.tickets.read(text, rank), (text) => { st.tickets.read(text.slice(0, 200_000), 1, true); st.tickets.titles(text.slice(0, 200_000)); },
            st.tests, (...run) => st.runs.add(...run));
        }
        await new Promise((r) => setImmediate(r));
      }
    } catch {
      /* gone, or not there yet */
    } finally {
      await fd?.close();
      st.busy = false;
    }
    return st.tickets;
  }

  /** panes: [{id, claude, codex: file, branch, screen: text of one whose log isn't here}].
   * who: the window they are in. Resolves to {id: [{key, url, title}]}. */
  async look(panes, site = null, who = null) {
    if (readSite(site)) this.known.site = readSite(site);
    const out = {};
    const used = new Set();
    this.runs = {}; // pane -> how the tests its agent ran went
    for (const p of panes) {
      const file = p.codex || this.claudeLog(p.claude);
      const key = file ? (p.codex ? `codex:${file}` : `claude:${p.claude}`) : `screen:${p.id}:${p.agent || ""}`;
      used.add(key);
      let tickets;
      if (file) {
        tickets = await this.follow(key, file);
        this.runs[p.id] = this.logs.get(key).runs.list();
      }
      else {
        const st = this.logs.get(key) || { tickets: new Tickets(this.known) };
        this.logs.set(key, st);
        ({ tickets } = st);
        // it says what both said: enough for a link, or for a key once Jira is the subject
        if (p.screen && p.screen !== st.seen) {
          st.seen = p.screen;
          if (/\bjira\b/i.test(p.screen)) tickets.jira = true;
          tickets.found.clear();
          tickets.read(p.screen, 1);
          if (tickets.jira) for (const m of p.screen.matchAll(/^\s*[>›❯]\s.*$/gm)) tickets.read(m[0], 3);
        }
      }
      out[p.id] = tickets.list(p.branch);
    }
    this.uses.set(who, used);
    this.tidy();
    await this.save();
    return out;
  }

  /** A window is gone. */
  forget(who) {
    this.uses.delete(who);
    this.tidy();
  }

  /** Let go of what no window has any more. */
  tidy() {
    const used = [...this.uses.values()];
    for (const k of this.logs.keys()) if (!used.some((u) => u.has(k))) this.logs.delete(k);
  }

  async save() {
    const now = JSON.stringify(this.known);
    if (now === this.saved || !this.file) return;
    this.saved = now;
    await fs.promises.writeFile(`${this.file}.new`, now, { mode: 0o600 }).then(() => fs.promises.rename(`${this.file}.new`, this.file)).catch(() => {});
  }
}

module.exports = { TicketWatch, usualSite, readLine };
