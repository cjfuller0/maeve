// Git for the "Ready to Land" pane: how branches stand to the main one and to each other,
// without touching any folder, and merging one.
"use strict";
const { execFile } = require("child_process");

const MAX = 8 << 20;

/** Runs git here or on a server; resolves to {code, out, err}, whatever git thinks of it. */
const runner = (host) => (cwd, ...args) => {
  const all = ["-c", "core.quotepath=off", ...args];
  if (host) return host.exec(["git", ...all], { cwd, limit: 30 });
  return new Promise((resolve) => {
    execFile("git", all, { cwd, maxBuffer: MAX, timeout: args[0] === "merge" ? 300_000 : 30_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } },
      (e, out, err) => resolve({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, out, err: err || e?.message || "" }));
  });
};

const saying = (git) => async (...args) => {
  const r = await git(...args);
  if (r.code) throw new Error(r.err.trim().split("\n")[0].replace(/^(fatal|error): /, "") || "git failed");
  return r.out.replace(/\s+$/, ""); // not at the start: a status can begin with a space
};

/** The branch that others go into: a local one if there is, as that is what is merged into. */
async function baseOf(root, git) {
  const has = async (ref) => !(await git(root, "rev-parse", "-q", "--verify", `${ref}^{commit}`)).code;
  const remote = (await git(root, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD")).out.trim().replace(/^origin\//, "");
  for (const b of [...new Set([remote, "main", "master"])].filter(Boolean)) {
    if (await has(`refs/heads/${b}`)) return { name: b, ref: `refs/heads/${b}`, local: true };
    if (await has(`refs/remotes/origin/${b}`)) return { name: `origin/${b}`, ref: `refs/remotes/origin/${b}`, local: false };
  }
  return null;
}

const tried = new Map(); // "commit commit" -> files: the same two always merge the same way
/** The files two commits conflict in: [] when they merge cleanly. */
async function conflicts(root, a, b, git) {
  const key = `${a} ${b}`;
  if (tried.has(key)) return tried.get(key);
  const r = await git(root, "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b);
  if (r.code !== 0 && r.code !== 1) throw new Error(/unknown option|usage:/i.test(r.err) ? "this needs git 2.38 or newer" : r.err.trim().split("\n")[0] || "git could not compare them");
  const files = r.code ? [...new Set(r.out.split("\0").slice(1).filter(Boolean))] : [];
  if (tried.size > 500) tried.clear();
  tried.set(key, files);
  return files;
}

async function one(dir, git) {
  const say = saying(git);
  const [root, common] = (await say(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir")).split("\n");
  const branch = (await git(root, "symbolic-ref", "-q", "--short", "HEAD")).out.trim();
  if (!branch) return null; // in the middle of a rebase, or looking at an old commit
  const base = await baseOf(root, git);
  if (!base || base.name === branch || base.name === `origin/${branch}`) return null;
  const [head, baseHead] = await Promise.all([say(root, "rev-parse", "HEAD"), say(root, "rev-parse", base.ref)]);
  const [ahead, behind, status, stat, clash] = await Promise.all([
    say(root, "rev-list", "--count", `${baseHead}..${head}`), say(root, "rev-list", "--count", `${head}..${baseHead}`),
    say(root, "status", "--porcelain", "-z"), say(root, "diff", "--numstat", "--no-renames", "-z", `${baseHead}...${head}`), conflicts(root, baseHead, head, git),
  ]);
  const files = stat.split("\0").filter(Boolean).map((l) => l.split("\t"));
  const sum = (i) => files.reduce((n, f) => n + (+f[i] || 0), 0);
  return {
    root, common, branch, base: base.name, local: base.local, head, baseHead, ahead: +ahead, behind: +behind,
    dirty: status.split("\0").filter((l) => /^[ MADRCUT?!]{2} /.test(l)).length,
    files: files.map((f) => f[2]), added: sum(0), removed: sum(1), conflicts: clash,
  };
}

/** How the branches in these folders stand, in the same order; null for a folder with nothing
 * to land, and {error} when git has a problem with it. clashes: [{i, branch, files}], the others
 * that it doesn't merge with. */
async function look(dirs, host = null) {
  const git = runner(host);
  const all = await Promise.all(dirs.map((d) => one(d, git).catch((e) => (/not a git repository/.test(e.message) ? null : { error: e.message }))));
  const real = all.map((b, i) => ({ b, i })).filter(({ b }) => b && !b.error);
  for (const { b } of real) b.clashes = [];
  for (const [n, x] of real.entries()) {
    for (const y of real.slice(n + 1)) {
      if (x.b.common !== y.b.common || x.b.branch === y.b.branch || !x.b.ahead || !y.b.ahead) continue;
      const theirs = new Set(y.b.files);
      if (!x.b.files.some((f) => theirs.has(f))) continue;
      const files = await conflicts(x.b.root, x.b.head, y.b.head, git).catch(() => []);
      if (!files.length) continue;
      x.b.clashes.push({ i: y.i, branch: y.b.branch, files });
      y.b.clashes.push({ i: x.i, branch: x.b.branch, files });
    }
  }
  return all;
}

/** Merge the branch checked out in dir into the main one, if both are still the commits that
 * were shown. Nothing is pushed. */
async function land(dir, { head, baseHead }, host = null) {
  const git = runner(host);
  const say = saying(git);
  const now = await one(dir, git);
  if (!now) throw new Error("there is nothing to land there");
  if (now.head !== head || now.baseHead !== baseHead) throw new Error("something was committed since: have another look");
  if (now.dirty) throw new Error("not everything there is committed");
  if (now.conflicts.length) throw new Error(`it conflicts with ${now.base}`);
  if (!now.local) throw new Error(`there is no local ${now.base.replace("origin/", "")} to merge into`);
  if (!now.ahead) throw new Error(`it is in ${now.base} already`);
  const message = `Merge branch '${now.branch}'`;
  const trees = (await say(dir, "worktree", "list", "--porcelain")).split("\n\n");
  const at = trees.find((t) => t.split("\n").includes(`branch refs/heads/${now.base}`))?.match(/^worktree (.*)$/m)?.[1];
  if (at) {
    if (await say(at, "status", "--porcelain", "--untracked-files=no")) throw new Error(`${now.base} has changes that aren't committed, in ${at}`);
    const r = await git(at, "merge", "--no-ff", "-m", message, head);
    if (r.code) {
      await git(at, "merge", "--abort");
      throw new Error(`git did not merge it: ${(r.err || r.out).trim().split("\n")[0]}`);
    }
  } else {
    // nobody has the main branch open: no folder is needed to merge
    const tree = (await say(dir, "merge-tree", "--write-tree", baseHead, head)).split("\n")[0];
    const made = await say(dir, "commit-tree", tree, "-p", baseHead, "-p", head, "-m", message);
    await say(dir, "update-ref", "-m", `merge ${now.branch}`, `refs/heads/${now.base}`, made, baseHead);
  }
  return { base: now.base, branch: now.branch };
}

module.exports = { look, land };
