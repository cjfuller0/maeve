// Process information for panes, on Linux and macOS: the process table, what a pane
// runs in the foreground, its working directory and listening TCP ports, and which
// coding-agent vendors are running in it.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const IS_MAC = process.platform === "darwin";

function run(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 << 20 }, (err, stdout) => resolve(err && !stdout ? "" : stdout || ""));
  });
}

/** Parses `ps -A -ww -o pid=,ppid=,pgid=,tpgid=,args=` output. */
function parsePs(text) {
  const procs = new Map();
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/);
    if (!m) continue;
    procs.set(+m[1], { pid: +m[1], ppid: +m[2], pgid: +m[3], tpgid: +m[4], args: m[5] });
  }
  const kids = new Map();
  for (const p of procs.values()) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  return { procs, kids };
}

async function psTable() {
  return parsePs(await run("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,tpgid=,args="]));
}

function descendants(pid, table) {
  const out = [pid];
  for (let i = 0; i < out.length; i++) out.push(...(table.kids.get(out[i]) || []));
  return out;
}

/** The processes of a terminal's own agents. Not of an agent that another one started, for a
 * review or a test: that one isn't what the terminal shows, and what the screen says of
 * its work isn't about it. */
function agentPids(pid, table) {
  const out = [];
  const look = (p, within) => {
    const v = vendorOf(table.procs.get(p)?.args || "");
    if (v && (!within || v === within)) out.push(p);
    for (const k of table.kids.get(p) || []) look(k, within || v);
  };
  look(pid, null);
  return out;
}

const SCRIPT_RUNNERS = new Set(["python", "python3", "node", "bun", "deno", "ruby", "perl", "sh", "bash", "zsh"]);

/** Splits a ps args string into argv (good enough: ps does not keep quoting). */
const argvOf = (args) => args.trim().split(/\s+/).filter(Boolean);

/** [name, ...args] with script runners unwrapped: `node /x/codex.js` -> codex.js. */
function programOf(args) {
  const argv = argvOf(args);
  if (!argv.length) return [];
  let name = path.basename(argv[0]).replace(/^-/, ""); // login shells show as -zsh
  let rest = argv.slice(1);
  const runner = name.replace(/[\d.]+$/, "");
  if (SCRIPT_RUNNERS.has(runner) && rest.length && !rest[0].startsWith("-")) {
    name = path.basename(rest[0]);
    rest = rest.slice(1);
  }
  return [name, ...rest];
}

/** A short display form of a command line, e.g. 'btop' or 'npm run dev'. */
function commandLabel(args) {
  const text = programOf(args).join(" ");
  return text.length <= 40 ? text : text.slice(0, 39) + "…";
}

/** What the pane's shell runs in the foreground, or null at the prompt. */
function foreground(shellPid, table) {
  const sh = table.procs.get(shellPid);
  if (!sh || sh.tpgid <= 0 || sh.tpgid === sh.pgid) return null;
  const leader = table.procs.get(sh.tpgid);
  if (leader) return commandLabel(leader.args);
  for (const p of table.procs.values()) if (p.pgid === sh.tpgid) return commandLabel(p.args);
  return null;
}

// Coding agents by program name. Order is the vendor colour order in the usage chart.
const VENDORS = [
  { id: "claude", label: "Claude", match: (n) => n === "claude" },
  { id: "codex", label: "Codex", match: (n) => /^codex(\.js)?$|^codex-/.test(n) },
  { id: "cursor", label: "Cursor", match: (n) => /^cursor-agent/.test(n) },
  { id: "gemini", label: "Gemini", match: (n) => /^gemini(\.js)?$/.test(n) },
  { id: "copilot", label: "Copilot", match: (n) => n === "copilot" },
  { id: "other", label: "Other", match: (n) => Object.hasOwn(OTHERS, n.replace(/\.js$/, "")) },
];
// The ones without a colour of their own in the chart, by the name to show.
const OTHERS = {
  aider: "Aider", opencode: "OpenCode", amp: "Amp", qwen: "Qwen Code", goose: "Goose", "kiro-cli": "Kiro", droid: "Droid", pi: "Pi",
  crush: "Crush", auggie: "Auggie", kimi: "Kimi", grok: "Grok", cline: "Cline", devin: "Devin", agy: "Antigravity",
};

/** What to call an agent that counts as "other", or null. */
const otherName = (args) => {
  const n = (programOf(args)[0] || "").replace(/\.js$/, "");
  return Object.hasOwn(OTHERS, n) ? OTHERS[n] : null;
};

function vendorOf(args) {
  const [name, sub] = programOf(args);
  if (!name) return null;
  // claude's own background workers live outside the pane; a pane runs the client
  if (name === "claude" && sub === "bg-pty-host") return null;
  return VENDORS.find((v) => v.match(name))?.id || null;
}

/** Working directories of pids. */
async function cwds(pids) {
  const out = new Map();
  if (!pids.length) return out;
  if (!IS_MAC) {
    for (const pid of pids) {
      try {
        out.set(pid, fs.readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        /* gone */
      }
    }
    return out;
  }
  const text = await run("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]);
  let cur = null;
  for (const line of text.split("\n")) {
    if (line[0] === "p") cur = +line.slice(1);
    else if (line[0] === "n" && cur) out.set(cur, line.slice(1));
  }
  return out;
}

/** Map pid -> sorted listening TCP ports, for the given pids. */
async function listeningPorts(pids) {
  const want = new Set(pids);
  const out = new Map();
  const add = (pid, port) => {
    if (!want.has(pid)) return;
    if (!out.has(pid)) out.set(pid, new Set());
    out.get(pid).add(port);
  };
  if (IS_MAC) {
    const text = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]);
    let cur = null;
    for (const line of text.split("\n")) {
      if (line[0] === "p") cur = +line.slice(1);
      else if (line[0] === "n" && cur) {
        const m = line.match(/:(\d+)$/);
        if (m) add(cur, +m[1]);
      }
    }
  } else {
    const inodes = new Map();
    for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      let lines;
      try {
        lines = fs.readFileSync(f, "utf8").split("\n").slice(1);
      } catch {
        continue;
      }
      for (const ln of lines) {
        const x = ln.trim().split(/\s+/);
        if (x.length > 9 && x[3] === "0A") inodes.set(x[9], parseInt(x[1].split(":").pop(), 16));
      }
    }
    for (const pid of want) {
      let fds;
      try {
        fds = fs.readdirSync(`/proc/${pid}/fd`);
      } catch {
        continue;
      }
      for (const fd of fds) {
        try {
          const link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
          if (link.startsWith("socket:[")) {
            const port = inodes.get(link.slice(8, -1));
            if (port) add(pid, port);
          }
        } catch {
          /* closed */
        }
      }
    }
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));
}

/** {id, file}: the Codex conversation that one of these processes has open, by its log's
 * name. */
async function codexSession(pids, table) {
  const isLog = (file) => {
    const m = file.match(/\/rollout-[^/]*?-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/);
    return m ? { id: m[1], file } : null;
  };
  const mine = pids.filter((pid) => vendorOf(table.procs.get(pid)?.args || "") === "codex");
  if (IS_MAC) {
    if (!mine.length) return null;
    const text = await run("lsof", ["-a", "-w", "-p", mine.join(","), "-Fn"]);
    return text.split("\n").filter((l) => l[0] === "n").map((l) => isLog(l.slice(1))).find(Boolean) || null;
  }
  for (const pid of mine) {
    let fds = [];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const file = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
        if (isLog(file)) return isLog(file);
      } catch {
        /* closed since */
      }
    }
  }
  return null;
}

/** The ports worth showing of a terminal's programs: [{port, name}]. Not those an agent
 * itself listens on (for its editor, say): only what is started from it. */
function servers(pids, table, portsOf, not = new Set()) {
  const out = new Map();
  for (const pid of pids) {
    const args = table.procs.get(+pid)?.args || "";
    if (vendorOf(args)) continue;
    for (const port of portsOf(pid) || []) if (!not.has(port) && !out.has(port)) out.set(port, serverName(args));
  }
  return [...out].map(([port, name]) => ({ port, name })).sort((a, b) => a.port - b.port);
}

/** "python3 -m http.server" -> "http.server", "node …/vite/bin/vite.js" -> "vite". */
function serverName(args) {
  const [name, ...rest] = programOf(args);
  if (!name) return "";
  if (/^python[\d.]*$/.test(name) && rest[0] === "-m" && rest[1]) return rest[1].split(".").slice(-2).join(".");
  return name.replace(/\.(c|m)?(js|ts|py|rb)$/, "").slice(0, 24);
}

module.exports = {
  servers, codexSession, otherName, agentPids,
  parsePs, psTable, descendants, programOf, commandLabel, foreground, vendorOf, VENDORS, cwds, listeningPorts, IS_MAC,
};
