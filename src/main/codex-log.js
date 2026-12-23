// Whether Codex is at work, from its own log: each turn's start and end is a line in the
// conversation's rollout file. Read-only, and nothing of the user's Codex has to change.
"use strict";
const fs = require("fs");

const FIRST = 512 * 1024; // how far back to look for the latest turn, the first time

class CodexTurns {
  constructor() {
    this.files = new Map(); // path -> {offset, rest, turn}
  }

  /** {working, text, t}: the latest turn in a log, and Codex's last words once it is over;
   * null when there has been none. */
  look(file) {
    let st = this.files.get(file);
    let fd;
    try {
      fd = fs.openSync(file, "r");
    } catch {
      return null;
    }
    try {
      const { size } = fs.fstatSync(fd);
      if (!st || size < st.offset) this.files.set(file, st = { offset: Math.max(0, size - FIRST), rest: Buffer.alloc(0), turn: null });
      if (size === st.offset) return st.turn;
      const got = Buffer.alloc(Math.min(size - st.offset, 8 << 20));
      const n = fs.readSync(fd, got, 0, got.length, st.offset);
      st.offset += n;
      const all = Buffer.concat([st.rest, got.subarray(0, n)]);
      const end = all.lastIndexOf(10) + 1;
      st.rest = all.subarray(end);
      for (const line of all.toString("utf8", 0, end).split("\n")) {
        if (/"type":\s*"turn_context"/.test(line)) {
          const m = line.match(/"cwd":\s*("(?:\\.|[^"\\])*")/);
          if (m) st.dir = JSON.parse(m[1]);
          continue;
        }
        if (!/"type":\s*"(task_started|task_complete|turn_aborted)"/.test(line)) continue;
        try {
          const d = JSON.parse(line);
          if (d.type !== "event_msg") continue;
          const p = d.payload;
          const t = Date.parse(d.timestamp) || 0;
          if (p.type === "task_started") st.turn = { working: true, text: "", t };
          else st.turn = { working: false, text: String(p.last_agent_message || ""), t, ...(p.type === "turn_aborted" ? { stopped: true } : {}) };
        } catch {
          /* cut off at the start, or not JSON */
        }
      }
      return st.turn;
    } finally {
      fs.closeSync(fd);
    }
  }

  /** The folder the latest turn worked in, if its log has been looked at. */
  dirOf(file) {
    return this.files.get(file)?.dir || null;
  }

  /** Forget logs nobody has open. */
  keepOnly(files) {
    for (const f of this.files.keys()) if (!files.has(f)) this.files.delete(f);
  }
}

module.exports = { CodexTurns };
