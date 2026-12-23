// Files for the files pane: on this computer, or on a server through its Host (remote.js).
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX = 4 << 20;
const HITS = 300;

const expand = (dir) => dir.replace(/^~(?=\/|$)/, os.homedir());

/** Names in a folder, folders first: [{name, dir}]. */
async function list(dir, host) {
  let all;
  if (host) {
    const r = await host.exec(["ls", "-ApL"], { cwd: dir });
    if (r.code && !r.out) throw new Error(r.err.trim() || "that folder can't be read");
    all = r.out.split("\n").filter(Boolean).map((n) => ({ name: n.replace(/\/$/, ""), dir: n.endsWith("/") }));
  } else {
    all = (await fs.promises.readdir(expand(dir), { withFileTypes: true })).map((e) => {
      let isDir = e.isDirectory();
      if (e.isSymbolicLink()) {
        try {
          isDir = fs.statSync(path.join(expand(dir), e.name)).isDirectory();
        } catch {
          /* a link to nothing */
        }
      }
      return { name: e.name, dir: isDir };
    });
  }
  return all.filter((e) => e.name !== ".git").sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, "en", { numeric: true })).slice(0, 5000);
}

/** What tells one version of a file from the next; null if there is none. */
async function stamp(file, host) {
  if (host) {
    const r = await host.exec(["sh", "-c", 'stat -c "%Y.%s" -- "$1" 2>/dev/null || stat -f "%m.%z" -- "$1"', "sh", file]);
    return r.code ? null : r.out.trim();
  }
  const st = await fs.promises.stat(expand(file)).catch(() => null);
  return st && st.isFile() ? `${st.mtimeMs}.${st.size}` : null;
}

async function read(file, host) {
  const was = await stamp(file, host);
  if (was === null) return { text: "", stamp: null, fresh: true };
  if (Number(was.split(".").pop()) > MAX) throw new Error("too large to edit here (over 4 MB)");
  let text;
  if (host) {
    const r = await host.exec(["cat", "--", file]);
    if (r.code) throw new Error(r.err.trim() || "it can't be read");
    text = r.out;
  } else {
    const b = await fs.promises.readFile(expand(file));
    text = b.toString("utf8");
    if (!Buffer.from(text).equals(b)) throw new Error("not a text file (or not in UTF-8)");
  }
  if (text.includes("\0") || (host && text.includes("\ufffd"))) throw new Error("not a text file (or not in UTF-8)");
  return { text, stamp: was };
}

/** A picture, film or sound, in base64. */
async function media(file, host) {
  const was = await stamp(file, host);
  if (was === null) throw new Error("that file is gone");
  if (Number(was.split(".").pop()) > 60 << 20) throw new Error("too large to show here (over 60 MB)");
  if (!host) return (await fs.promises.readFile(expand(file))).toString("base64");
  const r = await host.exec(["sh", "-c", 'base64 < "$1"', "sh", file]);
  if (r.code) throw new Error(r.err.trim() || "it can't be read");
  return r.out.replace(/\s+/g, "");
}

/** Save, unless it isn't the version that was read any more. */
async function write(file, text, was, host) {
  if (await stamp(file, host) !== was) throw Object.assign(new Error("it was changed by something else since you opened it"), { conflict: true });
  if (!host) {
    // in place, not renamed over: links, owner and mode stay
    await fs.promises.writeFile(expand(file), text);
    return stamp(file);
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "maeve-save-"));
  try {
    const tmp = path.join(dir, "file");
    await fs.promises.writeFile(tmp, text, { mode: 0o600 });
    const up = await host.upload(tmp);
    const r = await host.exec(["sh", "-c", 'cat -- "$1" > "$2"; s=$?; rm -rf -- "$(dirname -- "$1")"; exit $s', "sh", up, file]);
    if (r.code) throw new Error(r.err.trim() || "it can't be written");
    return stamp(file, host);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/** Files whose name or text has the words: [{file, line, text}], names first (line 0). */
async function find(dir, text, host) {
  // in a repository what git tracks or would; elsewhere everything but hidden folders
  const script = `cd "$1" || exit
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git -c core.quotepath=off ls-files -co --exclude-standard | grep -iF -- "$2" | head -60
  echo //
  git -c core.quotepath=off grep -InFi --untracked --no-color -e "$2" 2>/dev/null | cut -c1-400 | head -${HITS}
else
  find . -path '*/.*' -prune -o -type f -print 2>/dev/null | sed 's|^\\./||' | head -20000 | grep -iF -- "$2" | head -60
  echo //
  grep -rInFi --exclude-dir='.[!.]*' --exclude-dir=node_modules -e "$2" . 2>/dev/null | sed 's|^\\./||' | cut -c1-400 | head -${HITS}
fi`;
  const argv = ["-c", script, "sh", dir, text];
  const out = host ? (await host.exec(["sh", ...argv])).out : await new Promise((resolve) => {
    execFile("sh", ["-c", script, "sh", expand(dir), text], { timeout: 20_000, maxBuffer: 8 << 20 }, (_e, o) => resolve(o));
  });
  const [names, hits = ""] = out.split(/^\/\/\n/m);
  return [
    ...names.split("\n").filter(Boolean).map((file) => ({ file, line: 0, text: "" })),
    ...hits.split("\n").map((l) => l.match(/^(.*?):(\d+):(.*)$/)).filter(Boolean).map((m) => ({ file: m[1], line: +m[2], text: m[3].trim().slice(0, 200) })),
  ];
}

/** The file that text in a terminal means, or null: absolute, ~ or from the folder. */
async function locate(dir, name, host) {
  const file = /^[/~]/.test(name) ? name : path.posix.join(dir, name);
  const full = host ? file.replace(/^~(?=\/)/, host.home) : expand(file); // a server has its own home
  return (await stamp(full, host)) === null ? null : full;
}

module.exports = { list, stamp, read, media, write, find, locate };
