// Saved layout: groups, workspaces, split trees and each pane's cwd / id / Claude session.
// Same JSON shape as the Python Maeve (version 1), which is imported on first run.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { restoreCommand } = require("./claude");

function legacyPath() {
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(base, "maeve", "session.json");
}

function load(file, { importLegacy = true } = {}) {
  for (const f of importLegacy ? [file, legacyPath()] : [file]) {
    try {
      const data = JSON.parse(fs.readFileSync(f, "utf8"));
      if ((data.groups || []).some((g) => (g.workspaces || []).length)) return data;
    } catch {
      /* missing or corrupt: try the next */
    }
  }
  return null;
}

function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

/** Adds `run` to every pane leaf: what to start in it to get its agent back. */
function withRestoreCommands(data, opts) {
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.split) {
      walk(node.a);
      walk(node.b);
      return;
    }
    const id = typeof node.id === "string" && /^[0-9a-f]{12}$/.test(node.id) ? node.id : null;
    const run = restoreCommand(id, node.claude || null, opts);
    if (run) node.run = run;
  };
  const each = (list) => {
    for (const ws of list || []) {
      walk(ws.layout);
      each(ws.children); // child workspaces, as in a tree-style sidebar
    }
  };
  for (const g of data.groups || []) each(g.workspaces);
  return data;
}

module.exports = { load, save, legacyPath, withRestoreCommands };
