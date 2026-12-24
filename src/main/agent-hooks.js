// Status from OpenCode itself rather than off its screen. It takes extra settings from the
// environment, so the user's own files stay as they are: a small script, first on PATH in
// Maeve's terminals, starts the real one with them. (Gemini, Cursor and Copilot have hooks
// too, but only in files of the user's, or root's: those are left alone.)
"use strict";
const fs = require("fs");
const path = require("path");

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** An OpenCode plugin: passes on when a turn starts and ends, and when it asks something. */
const openCodePlugin = (maeveCmd) => `// Written by Maeve: tells it what OpenCode is doing. Not in your own configuration.
import { spawn } from "node:child_process";
export const MaeveStatus = async ({ client }) => {
  if (!process.env.MAEVE_SURFACE) return {};
  const children = new Map(); // session -> whether another one started it
  const asking = new Set();
  let last = "", text = "", queue = Promise.resolve();
  const say = (event, more = {}) => {
    const now = JSON.stringify([event, more]);
    if (now === last) return;
    last = now;
    // one after the other, or "ready" could overtake "running"
    queue = queue.then(() => new Promise((done) => {
      const p = spawn(${JSON.stringify(maeveCmd)}, ["opencode-hook"], { stdio: ["pipe", "ignore", "ignore"] });
      p.on("error", done);
      p.on("close", done);
      p.stdin.on("error", () => {});
      p.stdin.end(JSON.stringify({ event, ...more }));
    }));
    return queue;
  };
  const isChild = async (id) => {
    if (!id) return false;
    if (!children.has(id)) children.set(id, await client.session.get({ path: { id } }).then((r) => !!r.data?.parentID, () => false));
    return children.get(id);
  };
  return {
    event: async ({ event }) => {
      const p = event.properties || {};
      if (event.type === "permission.asked" || event.type === "permission.updated" || event.type === "question.asked") {
        asking.add(p.id);
        say("asks", { text: p.questions?.[0]?.question || p.title || (p.permission ? "Wants permission: " + p.permission : "") });
      } else if (/^(permission|question)\\.(replied|rejected)$/.test(event.type)) {
        asking.delete(p.requestID || p.permissionID || p.id);
        if (!asking.size) say("working");
      } else if (event.type === "message.part.updated" && p.part?.type === "text") text = p.part.text || text;
      else if (event.type === "session.status" && p.status?.type !== "idle") {
        if (!asking.size && !(await isChild(p.sessionID))) say("working");
      } else if (event.type === "session.idle" && !(await isChild(p.sessionID))) {
        asking.clear();
        await say("done", { text });
      }
    },
  };
};
`;

/** Finds the real program behind the script's own folder: the same way as claude's. */
const WRAPPER = `#!/bin/sh
# Maeve's opencode: the real one, told to report its status to Maeve. MAEVE_AGENT_HOOKS=0 skips that.
here=$(cd "$(dirname "$0")" && pwd)
PATH=$(printf %s "$PATH" | tr ':' '\\n' | grep -vxF "$here" | paste -sd: -); export PATH
real=$(command -v opencode)
if [ -z "$real" ]; then echo "opencode: command not found" >&2; exit 127; fi
case "$MAEVE_SURFACE" in *[!0-9a-f]*|"") exec "$real" "$@";; esac
[ "$MAEVE_AGENT_HOOKS" = 0 ] && exec "$real" "$@"
`;

function install(binDir, maeveCmd) {
  if (process.env.MAEVE_AGENT_HOOKS === "0") return;
  const plugin = path.join(binDir, "opencode-status.mjs");
  fs.writeFileSync(plugin, openCodePlugin(maeveCmd));
  const inline = JSON.stringify({ plugin: [`file://${encodeURI(plugin)}`] });
  // With its first plugin ever, OpenCode installs packages in the user's configuration folder
  // and doesn't start until that is done: only where it has them already. And someone who passes
  // settings this way keeps theirs. For the others, status comes off the screen.
  fs.writeFileSync(path.join(binDir, "opencode"), `${WRAPPER}if [ -z "$OPENCODE_CONFIG_CONTENT" ] && [ -d "\${XDG_CONFIG_HOME:-$HOME/.config}/opencode/node_modules/@opencode-ai/plugin" ]; then OPENCODE_CONFIG_CONTENT=${shq(inline)}; export OPENCODE_CONFIG_CONTENT; fi
exec "$real" "$@"
`, { mode: 0o755 });
}

module.exports = { install, openCodePlugin };
