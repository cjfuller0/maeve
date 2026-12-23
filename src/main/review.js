// Git for the review pane and for worktrees.
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const MAX = 6 << 20;

/** The same for a server, by its Host (remote.js). */
const overThere = (host) => async (cwd, ...args) => {
  const r = await host.exec(["git", "-c", "core.quotepath=off", ...args], { cwd });
  if (r.code) throw new Error(r.code === 127 ? "git is not installed there, or the folder is gone" : r.err.trim().replace(/^fatal: /, "") || `git failed (${r.code})`);
  return r.out;
};

/** Runs git; resolves to its output, or rejects with what it said. */
function here(cwd, ...args) {
  return new Promise((resolve, reject) => {
    // no optional locks: an agent's own git commands must not find the index locked
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd, maxBuffer: MAX, timeout: 20_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } },
      (e, out, err) => {
        if (!e) return resolve(out);
        if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return reject(new Error("The changes are too large to show"));
        reject(new Error(e.code === "ENOENT" ? "git is not installed, or the folder is gone" : err.trim().replace(/^fatal: /, "") || e.message));
      });
  });
}

/** Where the branch left the main one, or null. */
async function forkPoint(root, git) {
  const main = await git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").then((s) => s.trim()).catch(() => null);
  for (const b of [main, "origin/main", "origin/master", "main", "master"].filter(Boolean)) {
    const base = await git(root, "merge-base", "HEAD", b).catch(() => null);
    if (base) return { base: base.trim(), name: b };
  }
  return null;
}

/** An untracked file as git would show it once added. */
function asNew(root, file) {
  try {
    const f = path.join(root, file);
    const st = fs.lstatSync(f);
    if (!st.isFile()) return "";
    const head = `diff --git a/${file} b/${file}\nnew file mode 100644\n`;
    const text = st.size > 400_000 ? null : fs.readFileSync(f);
    if (!text || text.includes(0)) return st.size ? `${head}Binary files /dev/null and b/${file} differ\n` : head;
    const lines = text.toString("utf8").replace(/\n$/, "").split("\n");
    return `${head}--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
  } catch {
    return "";
  }
}

/** The changes in dir's repository. since: "commit" (not committed yet) or "branch". */
async function changes(dir, since, there = null) {
  const git = there ? overThere(there) : here;
  const root = (await git(dir, "rev-parse", "--show-toplevel")).trim();
  const head = await git(root, "rev-parse", "--verify", "-q", "HEAD").then((s) => s.trim()).catch(() => null);
  const fork = since === "branch" && head ? await forkPoint(root, git) : null;
  if (since === "branch" && !fork) throw new Error("There is no main branch to compare with");
  const against = fork?.base || head || "4b825dc642cb6eb9a060e54bf8d69288fbee4904"; // the empty tree
  const text = await git(root, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-M", against, "--");
  const fresh = (await git(root, "ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter(Boolean);
  if (there && fresh.length) {
    const { out } = await there.exec(["sh", "-c", 'for f; do git -c core.quotepath=off diff --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ --no-index -- /dev/null "$f"; done', "sh", ...fresh.slice(0, 300)], { cwd: root });
    return { root, against: fork?.name || null, more: Math.max(0, fresh.length - 300), text: text + out };
  }
  return { root, against: fork?.name || null, more: Math.max(0, fresh.length - 300), text: text + fresh.slice(0, 300).map((f) => asNew(root, f)).join("") };
}

/** A folder with branch checked out, next to the repository; made if there is none. */
async function worktree(dir, branch, there = null) {
  const git = there ? overThere(there) : here;
  await git(dir, "check-ref-format", "--branch", branch).catch(() => { throw new Error(`"${branch}" can't be a branch's name`); });
  const list = (await git(dir, "worktree", "list", "--porcelain")).trim().split("\n\n").map((b) => ({
    dir: b.match(/^worktree (.*)$/m)?.[1], branch: b.match(/^branch refs\/heads\/(.*)$/m)?.[1],
  }));
  const has = list.find((w) => w.branch === branch);
  if (has) return { path: has.dir, made: false };
  const main = list[0].dir;
  const to = path.join(`${main}.worktrees`, branch.replace(/[^\w.-]+/g, "-"));
  const exists = await git(dir, "rev-parse", "--verify", "-q", `refs/heads/${branch}`).then(() => true, () => false);
  await git(dir, "worktree", "add", ...(exists ? [to, branch] : ["-b", branch, to]));
  return { path: to, made: true };
}

/** Commit everything the review shows, and maybe push. Hooks and signing are git's to do. */
async function commit(dir, message, push, there = null) {
  const git = there ? overThere(there) : here;
  if (!message.trim()) throw new Error("a commit needs a message");
  const root = (await git(dir, "rev-parse", "--show-toplevel")).trim();
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "-m", message);
  if (!push) return {};
  const branch = (await git(root, "symbolic-ref", "--short", "HEAD")).trim();
  const tracks = await git(root, "rev-parse", "--abbrev-ref", "@{upstream}").then(() => true, () => false);
  await git(root, "push", "-q", ...(tracks ? [] : ["-u", "origin", branch])).catch((e) => { throw new Error(`Committed, but not pushed: ${e.message}`); });
  return { pushed: true };
}

/** {clean} if dir is the top of a worktree that `git worktree add` made, else null. */
async function isWorktree(dir, there = null) {
  const git = there ? overThere(there) : here;
  const [top, own, common] = (await git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir")).trim().split("\n");
  if (own === common || top !== dir) return null;
  return { clean: !(await git(dir, "status", "--porcelain")).trim() };
}

/** Remove a worktree's folder. Its branch stays; git refuses if there is unsaved work. */
async function removeWorktree(dir, there = null) {
  const git = there ? overThere(there) : here;
  const common = (await git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
  await git(path.posix.dirname(common), "worktree", "remove", "--", dir);
}

/** Custom commands for the palette: "Name = command" lines, the user's and the project's. */
function customCommands(userFile, dir) {
  const read = (file, from) => {
    try {
      return fs.readFileSync(file, "utf8").split(/\r?\n/).flatMap((l) => {
        const m = l.match(/^\s*([^#=\s][^=]*?)\s*=\s*(\S.*?)\s*$/);
        return m ? [{ name: m[1], run: m[2], from }] : [];
      });
    } catch {
      return [];
    }
  };
  const out = read(userFile, "yours");
  for (let d = dir; d; d = path.dirname(d)) {
    const file = path.join(d, ".maeve", "commands");
    if (fs.existsSync(file)) return [...read(file, path.basename(d)), ...out];
    if (d === path.dirname(d)) break;
  }
  return out;
}

module.exports = { commit, isWorktree, removeWorktree, changes, worktree, customCommands };
