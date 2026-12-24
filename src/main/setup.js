// What a new worktree needs before an agent can work in it: the files that git leaves out
// (.env and such) are copied from the main checkout, and a command installs the packages.
// The command comes from the project, so it only runs once the user has said yes to it.
"use strict";
const fs = require("fs");
const path = require("path");

const MOST = 20_000; // files
const SCRIPT = ".maeve/setup";
const LOCKS = [
  // more than one of these: no telling which is the right one
  { "pnpm-lock.yaml": "pnpm install --frozen-lockfile", "bun.lock": "bun install --frozen-lockfile", "bun.lockb": "bun install --frozen-lockfile", "yarn.lock": "yarn install", "package-lock.json": "npm ci", "npm-shrinkwrap.json": "npm ci" },
  { "uv.lock": "uv sync", "poetry.lock": "poetry install" },
  { "Gemfile.lock": "bundle install" },
  { "composer.lock": "composer install" },
];

/** The command that these files at a project's top call for, or "". */
function guess(names) {
  return LOCKS.flatMap((kind) => {
    const runs = new Set(names.filter((n) => Object.hasOwn(kind, n)).map((n) => kind[n]));
    return runs.size === 1 ? [...runs] : [];
  }).join(" && ");
}

/** Ignored files to copy: those .worktreeinclude names (as .gitignore would), or without one every .env. */
async function wanted(git, main) {
  const ignored = (await git(main, "status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=all")).split("\0").filter((l) => l.startsWith("!! ")).map((l) => l.slice(3));
  const own = await git(main, "ls-files", "-z", "-o", "-i", "-X", ".worktreeinclude").then((s) => s.split("\0").filter(Boolean), (e) => {
    if (/cannot use|exclude file|No such file/i.test(e.message)) return null;
    throw e;
  });
  const files = own
    ? own.filter((f) => ignored.some((i) => i === f || (i.endsWith("/") && f.startsWith(i))))
    : ignored.filter((f) => /^\.env(\..+)?$/.test(path.posix.basename(f)));
  return files.filter((f) => !f.endsWith("/")); // a repository inside this one
}

// the same as copyHere, on a server: it has Python, and maybe no Node
const THERE = `import os, shutil, sys
main, to = sys.argv[1:3]
n = 0
for f in sys.argv[3:]:
    a, b = os.path.join(main, f), os.path.join(to, f)
    d = os.path.dirname(b)
    try:
        os.makedirs(d, exist_ok=True)
        if not (os.path.realpath(d) + "/").startswith(os.path.realpath(to) + "/") or os.path.lexists(b): continue
        if os.path.islink(a):
            goal = os.path.normpath(os.path.join(os.path.dirname(a), os.readlink(a)))
            os.symlink(os.readlink(a) if goal.startswith(main + "/") else goal, b)
        elif os.path.isfile(a): shutil.copy2(a, b)
        else: continue
        n += 1
    except OSError: pass
print(n)
`;

async function copyHere(main, to, files) {
  const top = await fs.promises.realpath(to);
  let n = 0;
  for (const f of files) {
    const a = path.join(main, f), b = path.join(to, f);
    try {
      await fs.promises.mkdir(path.dirname(b), { recursive: true });
      // the branch may have a link there that leads out of it
      if (!`${await fs.promises.realpath(path.dirname(b))}/`.startsWith(`${top}/`)) continue;
      const st = await fs.promises.lstat(a);
      if (st.isSymbolicLink()) {
        const link = await fs.promises.readlink(a);
        const goal = path.resolve(path.dirname(a), link);
        await fs.promises.symlink(goal.startsWith(`${main}/`) ? link : goal, b);
      } else if (st.isFile()) await fs.promises.copyFile(a, b, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      else continue;
      n++;
    } catch {
      /* counted by what is missing */
    }
  }
  return n;
}

/** Copy them to a new worktree. Never over something, and only what its branch ignores too:
 * a secret must not end up in a commit. Resolves to {copied, problem}. */
async function copy(git, main, to, there = null) {
  try {
    const all = await wanted(git, main);
    const files = [];
    for (let i = 0; i < Math.min(all.length, MOST); i += 300) {
      const some = all.slice(i, i + 300);
      // it fails when none is ignored. A name it has to quote doesn't match, and stays behind
      const yes = new Set((await git(to, "check-ignore", "--", ...some.map((f) => `./${f}`)).catch(() => "")).split("\n"));
      files.push(...some.filter((f) => yes.has(`./${f}`)));
    }
    let copied = 0;
    if (there) {
      for (let i = 0; i < files.length; i += 300) {
        const r = await there.exec(["python3", "-c", THERE, main, to, ...files.slice(i, i + 300)], { limit: 120 });
        if (r.code) throw new Error(r.err.trim().split("\n").pop() || "python3 failed");
        copied += +r.out;
      }
    } else copied = await copyHere(main, to, files);
    const left = all.length - copied;
    return { copied, problem: left ? `${left} ignored file${left === 1 ? " was" : "s were"} not copied` : null };
  } catch (e) {
    return { copied: 0, problem: `Ignored files were not copied: ${e.message}` };
  }
}

/** What the project's committed files offer: {run, script}. script: the text of .maeve/setup, if that is it. */
async function offer(git, dir) {
  const top = (await git(dir, "ls-tree", "-z", "HEAD", "--", SCRIPT)).split("\0")[0];
  if (/^100(644|755) blob /.test(top)) return { run: `sh ${SCRIPT}`, script: await git(dir, "show", `HEAD:${SCRIPT}`) };
  return { run: guess((await git(dir, "ls-tree", "-z", "--name-only", "HEAD")).split("\0")), script: null };
}

/** The answers, by project: {key: {offered, run}}. run "": nothing. */
class Allowed {
  constructor(file) {
    this.file = file;
  }

  all() {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) || {};
    } catch {
      return {};
    }
  }

  /** The command to run, "" for none, or null: ask (again, if the project's own has changed). */
  get(key, { run, script }) {
    const all = this.all();
    const had = Object.hasOwn(all, key) ? all[key] : null;
    return had && had.offered === (script ?? run) ? had.run : null;
  }

  set(key, { run, script }, chosen) {
    const all = { ...this.all(), [key]: { offered: script ?? run, run: chosen } };
    fs.writeFileSync(`${this.file}.new`, JSON.stringify(all, null, 1), { mode: 0o600 });
    fs.renameSync(`${this.file}.new`, this.file);
  }
}

module.exports = { guess, copy, offer, Allowed };
