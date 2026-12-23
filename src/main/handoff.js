// Moving work between this computer and a server: the branch and what isn't committed yet
// (new files too, but nothing git ignores) goes to the same folder in the other's home.
// Git carries it over ssh, and nothing at the other end is overwritten: if it has work of
// its own, that is said instead.
"use strict";
const { execFile } = require("child_process");
const os = require("os");
const path = require("path");

const REFS = ["refs/maeve/head", "refs/maeve/work"];

// Commit everything in the folder to refs/maeve/work, beside the branch, index untouched
const PACK = `set -e
cd "$1"
git rev-parse -q --verify HEAD >/dev/null || { echo "there is no commit yet" >&2; exit 1; }
branch=$(git symbolic-ref -q --short HEAD) || { echo "no branch is checked out" >&2; exit 1; }
top=$(git rev-parse --show-toplevel); cd "$top"
index=$(git rev-parse --git-dir)/maeve-index
cp "$(git rev-parse --git-path index)" "$index" 2>/dev/null || true
GIT_INDEX_FILE=$index git add -A
tree=$(GIT_INDEX_FILE=$index git write-tree); rm -f "$index"
work=$(echo "work in progress" | GIT_AUTHOR_NAME=maeve GIT_AUTHOR_EMAIL=maeve@localhost GIT_COMMITTER_NAME=maeve GIT_COMMITTER_EMAIL=maeve@localhost git commit-tree "$tree" -p HEAD)
git update-ref refs/maeve/head HEAD
git update-ref refs/maeve/work "$work"
printf '%s\\n%s\\n' "$top" "$branch"
git remote get-url origin 2>/dev/null || true`;

// Take what was sent: $1 folder, $2 branch, $3 origin's address
const UNPACK = `set -e
cd "$1"
if git rev-parse -q --verify HEAD >/dev/null && [ -n "$(git status --porcelain)" ]; then echo "$1 has changes that aren't committed" >&2; exit 1; fi
if git rev-parse -q --verify "refs/heads/$2" >/dev/null && ! git merge-base --is-ancestor "refs/heads/$2" refs/maeve/head; then echo "the branch $2 has commits there that aren't here" >&2; exit 1; fi
git checkout -q -B "$2" refs/maeve/head
git read-tree -u --reset refs/maeve/work
git reset -q
if [ -n "$3" ] && ! git remote get-url origin >/dev/null 2>&1; then git remote add origin "$3"; fi`;

const local = (cmd, args, env = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 600_000, maxBuffer: 1 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } },
    (e, out, err) => (e ? reject(new Error(err.trim().split("\n").slice(-3).join(" ") || e.message)) : resolve(out)));
});

async function there(host, argv) {
  const r = await host.exec(argv, { limit: 120 });
  if (r.code) throw new Error(r.err.trim().split("\n").slice(-3).join(" ") || `git failed on ${host.name}`);
  return r.out;
}

const read = (out) => {
  const [top, branch, origin = ""] = out.trim().split("\n");
  // an address can hold a password: that stays here
  return { top, branch, origin: origin.replace(/^(https?:\/\/)[^@/]*@/, "$1") };
};

/** The folder in one home that matches one in another. */
function twin(dir, home, otherHome) {
  const rel = path.relative(home, dir);
  return path.posix.join(otherHome, !rel || rel.startsWith("..") ? path.basename(dir) : rel);
}

const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
const over = (host) => ({ GIT_SSH_COMMAND: `${q(host.ssh)} -o ControlMaster=no -o ${q(`ControlPath=${host.shared}`)}`, GIT_SSH_VARIANT: "ssh", ...host.env });
const address = (host, dir) => `${host.name}:${dir}`;

/** Send dir's repository to the server. Resolves to {path, branch}. */
async function send(dir, host) {
  const { top, branch, origin } = read(await local("sh", ["-c", PACK, "sh", dir]));
  const to = twin(top, os.homedir(), host.home);
  await there(host, ["sh", "-c", 'set -e; mkdir -p "$1"; cd "$1"; if [ ! -e .git ]; then [ -z "$(ls -A)" ] || { echo "$1 is there already, and is not a git repository" >&2; exit 1; }; git init -q; fi', "sh", to]);
  await local("git", ["-C", top, "push", "-q", "--no-verify", address(host, to), ...REFS.map((r) => `+${r}:${r}`)], over(host));
  await there(host, ["sh", "-c", UNPACK, "sh", to, branch, origin]);
  return { path: to, branch };
}

/** And back again, from the server's dir. */
async function fetch(dir, host) {
  const { top, branch } = read(await there(host, ["sh", "-c", PACK, "sh", dir]));
  const to = twin(top, host.home, os.homedir());
  await local("sh", ["-c", 'set -e; mkdir -p "$1"; cd "$1"; if [ ! -e .git ]; then [ -z "$(ls -A)" ] || { echo "$1 is not a git repository" >&2; exit 1; }; git init -q; fi', "sh", to]);
  await local("git", ["-C", to, "fetch", "-q", "--no-tags", address(host, top), ...REFS.map((r) => `+${r}:${r}`)], over(host));
  await local("sh", ["-c", UNPACK, "sh", to, branch, ""]).catch((e) => { throw new Error(e.message.replace("there that aren't here", "here that aren't there")); });
  return { path: to, branch };
}

module.exports = { send, fetch, twin };
