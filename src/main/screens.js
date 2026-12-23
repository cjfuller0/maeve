// What terminals showed, for after a restart of the computer: with their programs gone,
// their text comes back above the new shell. One file each, readable only by the user.
"use strict";
const fs = require("fs");
const path = require("path");

const MAX = 2 << 20;
const okId = (id) => /^[0-9a-f]{12}$/.test(id || "");

class Screens {
  constructor(dir) {
    this.dir = dir;
  }

  file(id) {
    return path.join(this.dir, id);
  }

  save(id, text) {
    if (!okId(id) || typeof text !== "string") return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (text.length > MAX) text = text.slice(text.indexOf("\n", text.length - MAX) + 1);
    fs.writeFileSync(`${this.file(id)}.new`, text, { mode: 0o600 });
    fs.renameSync(`${this.file(id)}.new`, this.file(id));
  }

  read(id) {
    try {
      return okId(id) ? fs.readFileSync(this.file(id), "utf8") : "";
    } catch {
      return "";
    }
  }

  forget(id) {
    if (okId(id)) fs.rmSync(this.file(id), { force: true });
  }

  /** Drop all but these: terminals that are closed, or nothing any more by setting. */
  keepOnly(ids) {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const n of names) if (!ids.has(n)) fs.rmSync(path.join(this.dir, n), { force: true });
  }
}

module.exports = { Screens };
