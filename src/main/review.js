// Git for the review pane and for worktrees.
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const setup = require("./setup");

const MAX = 6 << 20;

const LONG = 300_000; // hooks and the network take their time
const limit = (args) => (/^(commit|push|pull|worktree)$/.test(args.find((a) => a[0] !== "-")) ? LONG : 20_000);

// new files: how many to show, the largest one, and all of them together
const FRESH = 300, BIG = 400_000, ALL = 3 << 20;

/** The same for a server, by its Host (remote.js). */
const overThere = (host) => async (cwd, ...args) => {
  const r = await host.exec(["git", "-c", "core.quotepath=off", ...args], { cwd, limit: limit(args) / 1000 });
  if (r.code) throw new Error(r.code === 127 ? "git is not installed there, or the folder is gone" : r.err.trim().replace(/^fatal: /, "") || `git failed (${r.code})`);
  return r.out;
};

/** Runs git; resolves to its output, or rejects with what it said. */
function here(cwd, ...args) {
  return new Promise((resolve, reject) => {
    // no optional locks: an agent's own git commands must not find the index locked
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd, maxBuffer: MAX, timeout: limit(args), env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } },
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

let seen = new Map(); // path -> {stamp, text}: the pane looks every 2 s, and most files stay the same

/** An untracked file as git would show it once added. */
async function asNew(root, file, now) {
  try {
    const f = path.join(root, file);
    const st = await fs.promises.lstat(f);
    if (!st.isFile()) return "";
    const stamp = `${st.mtimeMs} ${st.ctimeMs} ${st.size}`;
    const had = seen.get(f);
    const text = had?.stamp === stamp ? had.text : await newText(f, file, st);
    now.set(f, { stamp, text });
    return text;
  } catch {
    return "";
  }
}

async function newText(f, file, st) {
  const head = `diff --git a/${file} b/${file}\nnew file mode 100644\n`;
  const text = st.size > BIG ? null : await fs.promises.readFile(f);
  if (!text?.length || text.includes(0)) return st.size ? `${head}Binary files /dev/null and b/${file} differ\n` : head;
  const lines = text.toString("utf8").replace(/\n$/, "").split("\n");
  return `${head}--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
}

/** The new files' diffs, as many as fit: {text, shown}. */
async function allNew(root, files) {
  const now = new Map();
  let text = "", shown = 0;
  for (const f of files) {
    const one = await asNew(root, f, now);
    if (text.length + one.length > ALL) break;
    text += one;
    shown++;
  }
  seen = now;
  return { text, shown };
}

// The same on a server. git says 1 when files differ, so the loop ends with its own code;
// how many were shown is the last line of what it says.
const ALL_NEW = `n=0 all=0
for f; do
  if [ -f "$f" ] && [ ! -L "$f" ]; then
    s=$(wc -c < "$f") || s=0
    if [ "$s" -gt ${BIG} ]; then
      printf 'diff --git a/%s b/%s\\nnew file mode 100644\\nBinary files /dev/null and b/%s differ\\n' "$f" "$f" "$f"
      n=$((n + 1)); continue
    fi
    all=$((all + s))
    [ "$all" -gt ${ALL} ] && break
  fi
  git -c core.quotepath=off diff --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ --no-index -- /dev/null "$f"
  n=$((n + 1))
done
echo "$n" >&2
exit 0`;

async function allNewThere(host, root, files) {
  const r = await host.exec(["sh", "-c", ALL_NEW, "sh", ...files], { cwd: root });
  if (r.code) throw new Error(r.err === "too much output" ? "The changes are too large to show" : r.err.trim() || "the new files can't be read");
  return { text: r.out, shown: +r.err.trim().split("\n").pop() || 0 };
}

/** The branch, and how far it and its upstream are apart, as of the last fetch or push. */
async function branch(root, git) {
  const out = await git(root, "status", "--porcelain=v2", "--branch", "--untracked-files=no").catch(() => "");
  const [, ahead, behind] = out.match(/^# branch\.ab \+(\d+) -(\d+)$/m) || [];
  const name = out.match(/^# branch\.head (.*)$/m)?.[1] || null;
  return { name: name === "(detached)" ? null : name, tracks: ahead !== undefined, ahead: +ahead || 0, behind: +behind || 0 };
}

/** The latest commits: [{hash, subject, who, t, pushed}]. */
async function history(dir, there = null) {
  const git = there ? overThere(there) : here;
  const out = await git(dir, "log", "-n", "100", "--format=%H%x1f%s%x1f%an%x1f%ct").catch((e) => { if (/does not have any commits/.test(e.message)) return ""; throw e; });
  const ahead = new Set((await git(dir, "rev-list", "-n", "100", "@{upstream}..HEAD").catch(() => "")).split("\n"));
  const tracks = await git(dir, "rev-parse", "-q", "--verify", "@{upstream}").then(() => true, () => false);
  return out.split("\n").filter(Boolean).map((l) => {
    const [hash, subject, who, t] = l.split("\x1f");
    return { hash, subject, who, t: t * 1000, pushed: tracks ? !ahead.has(hash) : null };
  });
}

/** What one commit changed; of a merge, against its first parent. */
async function shown(dir, hash, there = null) {
  if (!/^[0-9a-f]{7,64}$/.test(hash)) throw new Error("no such commit");
  const git = there ? overThere(there) : here;
  const text = await git(dir, "show", "--format=", "--first-parent", "-m", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-M", hash, "--");
  return { text, more: 0, message: (await git(dir, "log", "-1", "--format=%B", hash)).trim() };
}

/** push or pull. A pull only goes forward: anything else is for the user, or an agent. */
async function sync(dir, how, there = null) {
  const git = there ? overThere(there) : here;
  if (how === "pull") await git(dir, "pull", "-q", "--ff-only");
  else await push(dir, git);
  return {};
}

/** Back to how a file is in the last commit. trash(path): for a file git doesn't have. */
async function discard(dir, { path: file, from, status }, trash, there = null) {
  const git = there ? overThere(there) : here;
  const root = (await git(dir, "rev-parse", "--show-toplevel")).trim();
  const lit = "--literal-pathspecs";
  if (status === "new" || status === "renamed") {
    if (there) throw new Error("a new file on a server can't be put in the trash: remove it there yourself");
    await git(root, lit, "rm", "-q", "--cached", "--ignore-unmatch", "--", file);
    await trash(path.join(root, file));
    if (!from) return {};
  }
  await git(root, lit, "restore", "--source=HEAD", "--staged", "--worktree", "--", from || file);
  return {};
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
  const at = await branch(root, git);
  const fresh = (await git(root, "ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter(Boolean);
  const some = fresh.slice(0, FRESH);
  const added = !some.length ? { text: "", shown: 0 } : there ? await allNewThere(there, root, some) : await allNew(root, some);
  return { root, at, against: fork?.name || null, more: fresh.length - added.shown, text: text + added.text };
}

/** A folder with branch checked out, next to the repository; made if there is none.
 * copyIgnored: with the files that git leaves out but a program needs (setup.js). */
async function worktree(dir, branch, there = null, copyIgnored = false) {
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
  return { path: to, made: true, ...(copyIgnored ? await setup.copy(git, main, to, there) : {}) };
}

/** What sets a new worktree of this project up: {key, name, run, script, allowed}. */
async function setupOf(dir, allowed, there = null) {
  const git = there ? overThere(there) : here;
  const main = (await git(dir, "worktree", "list", "--porcelain")).match(/^worktree (.*)$/m)[1];
  const key = `${there ? `${there.name}:` : ""}${main}`;
  const offered = await setup.offer(git, dir);
  return { key, name: path.posix.basename(main), ...offered, allowed: allowed.get(key, offered) };
}

async function push(root, git) {
  const branch = (await git(root, "symbolic-ref", "--short", "HEAD")).trim();
  const tracks = await git(root, "rev-parse", "--abbrev-ref", "@{upstream}").then(() => true, () => false);
  await git(root, "push", "-q", ...(tracks ? [] : ["-u", "origin", branch]));
}

/** Commit everything the review shows, or only some files, and maybe push. Hooks and
 * signing are git's to do. */
async function commit(dir, message, andPush, there = null, only = null) {
  const git = there ? overThere(there) : here;
  if (!message.trim()) throw new Error("a commit needs a message");
  const root = (await git(dir, "rev-parse", "--show-toplevel")).trim();
  if (only) {
    if (!only.length) throw new Error("no file is chosen");
    // what else is staged stays so
    await git(root, "--literal-pathspecs", "add", "-A", "--", ...only);
    await git(root, "--literal-pathspecs", "commit", "-q", "-m", message, "--", ...only);
  } else {
    await git(root, "add", "-A");
    await git(root, "commit", "-q", "-m", message);
  }
  if (!andPush) return {};
  await push(root, git).catch((e) => { throw new Error(`Committed, but not pushed: ${e.message}`); });
  return { pushed: true };
}

/** {clean, ignored: what git leaves out, and would be gone too} if dir is the top of a worktree that `git worktree add` made, else null. */
async function isWorktree(dir, there = null) {
  const git = there ? overThere(there) : here;
  const [top, own, common] = (await git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir")).trim().split("\n");
  if (own === common || top !== dir) return null;
  const all = (await git(dir, "status", "--porcelain", "--ignored", "-z")).split("\0").filter(Boolean);
  const ignored = all.filter((l) => l.startsWith("!! ")).map((l) => l.slice(3));
  return { clean: all.length === ignored.length, ignored };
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

module.exports = { history, shown, sync, discard, commit, isWorktree, removeWorktree, changes, worktree, setupOf, customCommands };
