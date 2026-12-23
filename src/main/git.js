// Git branch for a directory (read from .git directly, no subprocess) and the pull
// request for a branch, looked up with `gh` in the background and cached.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

/** {branch, root} for dir, or null. */
function gitInfo(dir) {
  let d = dir;
  while (d && d !== path.dirname(d)) {
    let dotgit = path.join(d, ".git");
    try {
      const st = fs.statSync(dotgit, { throwIfNoEntry: false });
      if (st && st.isFile()) {
        // worktree / submodule: "gitdir: <path>"
        const gd = fs.readFileSync(dotgit, "utf8").trim().replace(/^gitdir: /, "");
        dotgit = path.isAbsolute(gd) ? gd : path.join(d, gd);
      }
      if (st) {
        const head = fs.readFileSync(path.join(dotgit, "HEAD"), "utf8").trim();
        const branch = head.startsWith("ref:") ? head.replace(/^ref: refs\/heads\//, "") : head.slice(0, 8);
        return { branch, root: d };
      }
    } catch {
      return null;
    }
    d = path.dirname(d);
  }
  return null;
}

class PRCache {
  constructor(gh, onUpdate, ttlMs = 120_000) {
    this.gh = gh;
    this.onUpdate = onUpdate;
    this.ttl = ttlMs;
    this.cache = new Map();
    this.pending = new Set();
  }

  /** repo: "owner/name", for a repository that isn't on this computer. */
  get(root, branch, repo = null) {
    if (!this.gh || !(root || repo) || !branch || branch === "main" || branch === "master") return null;
    const key = `${repo || root}\0${branch}`;
    const hit = this.cache.get(key);
    if ((!hit || Date.now() - hit.t > this.ttl) && !this.pending.has(key)) {
      this.pending.add(key);
      execFile(this.gh, ["pr", "view", ...(repo ? ["--repo", repo] : []), "--json", "number,state,isDraft", "--", branch], { cwd: repo ? undefined : root, timeout: 20_000 },
        (err, stdout) => {
          let info = null;
          if (!err) {
            try {
              info = JSON.parse(stdout);
            } catch {
              /* not JSON */
            }
          }
          this.cache.set(key, { t: Date.now(), info });
          this.pending.delete(key);
          this.onUpdate();
        });
    }
    return hit ? hit.info : null;
  }
}

function prLabel(info) {
  if (!info) return null;
  const state = info.isDraft ? "draft" : String(info.state || "").toLowerCase();
  return `#${info.number} ${state}`;
}

/** "owner/name" from a GitHub address, or null. */
function githubRepo(url) {
  const m = String(url || "").match(/^(?:https:\/\/(?:[^@/\s]+@)?|ssh:\/\/git@|git@)github\.com[:/]([\w-][\w.-]*\/[\w.-]+?)(?:\.git)?\/?$/);
  return m ? m[1] : null;
}

module.exports = { githubRepo, gitInfo, PRCache, prLabel };
