// Where the settings file is, and reading and writing it. Used by the app and by the
// `maeve config` command. The place is the same on macOS and Linux, whatever the
// environment says, so that it is easy to find.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { check, parse, update, migrate, template } = require("./settings");

function settingsPath(env = process.env, home = os.homedir()) {
  // a separate instance (tests, development) keeps its settings with its state
  if (env.MAEVE_STATE_DIR) return path.join(env.MAEVE_STATE_DIR, "maeve.conf");
  return path.join(home, ".config", "maeve", "maeve.conf");
}

const tilde = (p, home = os.homedir()) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

/** Create the file with every setting explained, if there is none; update an old one. */
function ensure(file, initial = {}) {
  const text = readText(file);
  if (text !== null) {
    const now = migrate(text);
    if (now !== text) fs.writeFileSync(file, now);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, update(template(tilde(file)), initial), { flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e; // e.g. a dangling symlink: leave it be
  }
}

/** {values, problems}; an unreadable file gives the defaults and says so. */
function load(file) {
  try {
    return parse(migrate(readText(file) ?? ""));
  } catch (e) {
    return { ...parse(""), problems: [{ line: 0, message: `could not read the file: ${e.message}` }] };
  }
}

/** Change settings in the file; throws on a bad value. Written in place, so a file
 * that is a symlink into a dotfiles repository stays one. */
function change(file, changes) {
  const ok = {};
  for (const [k, v] of Object.entries(changes)) {
    const r = check(k, v);
    if (r.error) throw new Error(r.error);
    ok[k] = r.value;
  }
  ensure(file);
  const before = readText(file) ?? "";
  const after = update(before, ok);
  if (after !== before) fs.writeFileSync(file, after);
}

module.exports = { settingsPath, tilde, ensure, load, change };
