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

/** Back to a Codex conversation, if its id is one. */
const codexCommand = (id) => (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id || "") ? `codex resume ${id}` : null);

/** Adds `run` to every pane leaf: what to start in it to get its agent back. */
function withRestoreCommands(data, opts) {
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.tabs) return node.tabs.forEach((t) => walk(t.layout));
    if (node.split) {
      walk(node.a);
      walk(node.b);
      return;
    }
    const id = typeof node.id === "string" && /^[0-9a-f]{12}$/.test(node.id) ? node.id : null;
    const run = (opts?.agents !== false && (restoreCommand(id, node.claude || null, opts) || codexCommand(node.codex))) || (typeof node.resume === "string" && node.resume) || null;
    if (run) node.run = run;
  };
  const each = (list) => {
    for (const ws of list || []) {
      if (!ws.ssh) walk(ws.layout);
      each(ws.children); // child workspaces, as in a tree-style sidebar
    }
  };
  for (const g of data.groups || []) each(g.workspaces);
  for (const w of data.windows || []) withRestoreCommands(w, opts);
  return data;
}

/** The ids of every saved pane, in every window. */
function paneIds(data) {
  const ids = new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.tabs) node.tabs.forEach((t) => walk(t.layout));
    else if (node.split) [node.a, node.b].forEach(walk);
    else ids.add(node.id);
  };
  const each = (list) => (list || []).forEach((ws) => { walk(ws.layout); each(ws.children); });
  for (const w of [data, ...(data?.windows || [])]) for (const g of w?.groups || []) each(g.workspaces);
  return ids;
}

/** Running terminals ({id, cwd}) that no pane in the saved session has. */
function unclaimed(data, running) {
  const ids = paneIds(data);
  return running.filter((p) => !ids.has(p.id));
}

/** The session with a workspace for each terminal found running without one. */
function withRecovered(data, lost) {
  if (!lost.length) return data;
  const out = data || { version: 1, groups: [] };
  let g = out.groups.find((x) => x.name == null);
  if (!g) out.groups.unshift(g = { name: null, workspaces: [] });
  for (const { id, cwd } of lost) (g.workspaces ||= []).push({ name: null, layout: { id, cwd } });
  return out;
}

module.exports = { codexCommand, load, save, legacyPath, withRestoreCommands, paneIds, unclaimed, withRecovered };
