// Claude Code integration: the `claude` wrapper that adds Maeve's hooks, and the
// restore decision for a pane after a restart.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { validSid } = require("../shared/claude-session");

const claudeDir = (home = os.homedir()) => path.join(home, ".claude");

/** Whether Claude Code saved a conversation for this session id (so --resume can work). */
function hasTranscript(sid, home) {
  if (!validSid(sid)) return false;
  const projects = path.join(claudeDir(home), "projects");
  let dirs;
  try {
    dirs = fs.readdirSync(projects);
  } catch {
    return false;
  }
  return dirs.some((d) => fs.existsSync(path.join(projects, d, `${sid}.jsonl`)));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/**
 * Claude Code background sessions that are still running, newest first, as
 * {short, sid}; with paneId, only those started from that pane. Read from the Claude
 * daemon's roster: each worker's launch args carry Maeve's hook settings, which name
 * the pane. Hooks can't be trusted for this: attaching fires none.
 */
function liveSessions(paneId, home, alive = pidAlive) {
  let workers;
  try {
    workers = JSON.parse(fs.readFileSync(path.join(claudeDir(home), "daemon", "roster.json"), "utf8")).workers || {};
  } catch {
    return [];
  }
  const found = [];
  for (const [short, w] of Object.entries(workers)) {
    try {
      const sid = w.sessionId;
      const args = (w.dispatch?.launch?.args || []).map(String).join(" ");
      if (!validSid(sid)) continue;
      if (paneId && !args.includes(`--surface ${paneId} `)) continue;
      if (!alive(Number(w.pid))) continue;
      found.push({ started: w.startedAt || 0, short, sid });
    } catch {
      /* malformed worker entry */
    }
  }
  return found.sort((a, b) => b.started - a.started).map(({ short, sid }) => ({ short, sid }));
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * What a restored pane runs to get its Claude conversation back:
 *  1. the saved session if still running in the background, else a running one
 *     started from this pane, that has a conversation: attach (fall back to resume);
 *  2. else the saved session if it has a transcript: resume it;
 *  3. else a fresh claude (an unused session has nothing to get back);
 *  4. null if the pane had no Claude at all.
 */
function restoreCommand(paneId, savedSid, { home, alive } = {}) {
  const live = liveSessions(null, home, alive);
  for (const { short, sid } of live) {
    if (sid === savedSid && hasTranscript(sid, home)) return `claude attach ${shq(short)} || claude --resume ${shq(sid)}`;
  }
  if (paneId) {
    for (const { short, sid } of liveSessions(paneId, home, alive)) {
      if (hasTranscript(sid, home)) return `claude attach ${shq(short)} || claude --resume ${shq(sid)}`;
    }
  }
  if (!savedSid) return null;
  if (hasTranscript(savedSid, home)) return `claude --resume ${shq(savedSid)}`;
  return "claude";
}

/** The sh wrapper that runs the real claude with Maeve's settings (hooks, statusline). */
function wrapperScript() {
  return `#!/bin/sh
# Maeve's claude wrapper: runs the real claude with hooks that show its status
# (Running / Needs input / Waiting) in Maeve's sidebar. MAEVE_CLAUDE_HOOKS=0 skips them.
here=$(cd "$(dirname "$0")" && pwd)
# Drop this dir from PATH for good, not just for the lookup: with two Maeve wrapper dirs
# on PATH (a Maeve started inside another) each would find the other forever.
PATH=$(printf %s "$PATH" | tr ':' '\\n' | grep -vxF "$here" | paste -sd: -); export PATH
real=$(command -v claude)
if [ -z "$real" ]; then echo "claude: command not found" >&2; exit 127; fi
case "$MAEVE_SURFACE" in *[!0-9a-f]*|"") exec "$real" "$@";; esac
# Subcommands (attach, agents, logs...) must come first: after --settings, claude reads
# \`attach <id>\` as a prompt instead.
case "$1" in attach|agents|logs|stop|rm|respawn|auth|mcp|plugin|plugins|doctor|install|update) exec "$real" "$@";; esac
if [ "$MAEVE_CLAUDE_HOOKS" != 0 ] && [ -r "$MAEVE_CLAUDE_SETTINGS" ]; then
  exec "$real" --settings "$(sed "s/__MAEVE_SURFACE__/$MAEVE_SURFACE/g" "$MAEVE_CLAUDE_SETTINGS")" "$@"
fi
exec "$real" "$@"
`;
}

/** Settings passed with --settings: hooks for status, and a statusline that only
 * forwards Claude's plan-limit data to Maeve (then runs the user's own, if any). */
function hookSettings(maeveCmd, sock) {
  const base = `${shq(maeveCmd)} claude-hook --surface __MAEVE_SURFACE__ --socket ${shq(sock)}`;
  const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SessionEnd"];
  const hooks = {};
  for (const ev of events) hooks[ev] = [{ hooks: [{ type: "command", command: base, timeout: 5 }] }];
  return {
    hooks,
    statusLine: {
      type: "command",
      command: `${shq(maeveCmd)} claude-statusline --surface __MAEVE_SURFACE__ --socket ${shq(sock)}`,
    },
  };
}

/** Writes bin/claude, bin/maeve and the settings file into binDir. */
function install(binDir, { execPath, cliPath, sock, runAsNode }) {
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const maeveCmd = path.join(binDir, "maeve");
  const env = runAsNode ? "ELECTRON_RUN_AS_NODE=1 " : "";
  fs.writeFileSync(maeveCmd, `#!/bin/sh\n${env}exec ${shq(execPath)} ${shq(cliPath)} "$@"\n`, { mode: 0o755 });
  const settings = path.join(binDir, "claude-settings.json");
  fs.writeFileSync(settings, JSON.stringify(hookSettings(maeveCmd, sock)));
  if (process.env.MAEVE_CLAUDE_HOOKS !== "0") {
    fs.writeFileSync(path.join(binDir, "claude"), wrapperScript(), { mode: 0o755 });
  }
  return { settings, maeveCmd };
}

module.exports = { hasTranscript, liveSessions, restoreCommand, wrapperScript, hookSettings, install, pidAlive, shq };
