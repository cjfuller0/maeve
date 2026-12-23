// Saved layouts: a workspace's tabs and splits with what each terminal runs, one JSON file
// each in the layouts folder beside the settings, or a project's .maeve/layouts.
"use strict";
const fs = require("fs");
const path = require("path");

const okName = (n) => typeof n === "string" && /^[^/\\.\x00-\x1f][^/\\\x00-\x1f]{0,79}$/.test(n);

/** Every leaf, seen as the renderer will: tabs count only at the top, and if there are any. */
function each(node, fn, top = true) {
  if (!node || typeof node !== "object") return;
  if (top && Array.isArray(node.tabs) && node.tabs.length) return node.tabs.forEach((t) => each(t?.layout, fn, false));
  if (node.split) {
    each(node.a, fn, false);
    each(node.b, fn, false);
  } else fn(node);
}

const OWN = ["id", "status", "claude", "codex", "asleep"]; // of one terminal, not of a layout
const RUNS = ["run", "resume"]; // what it starts: now, and when it is back after a restart

/** Folders inside base become relative to it, so that the layout works for another one. */
function portable(layout, base) {
  const copy = JSON.parse(JSON.stringify(layout));
  each(copy, (leaf) => {
    for (const k of OWN) delete leaf[k];
    for (const k of ["cwd", "files", "review", "file"]) {
      if (typeof leaf[k] !== "string") continue;
      const rel = path.posix.relative(base, leaf[k]);
      if (!rel.startsWith("..")) leaf[k] = rel || ".";
    }
  });
  return copy;
}

function placed(layout, base) {
  const copy = JSON.parse(JSON.stringify(layout));
  each(copy, (leaf) => {
    for (const k of OWN) delete leaf[k];
    for (const k of RUNS) if (typeof leaf[k] !== "string") delete leaf[k];
    if (!leaf.cwd && !leaf.browser && !leaf.files && !leaf.review && !leaf.notes) leaf.cwd = ".";
    for (const k of ["cwd", "files", "review", "file"]) if (typeof leaf[k] === "string" && !/^[/~]/.test(leaf[k])) leaf[k] = path.posix.join(base, leaf[k]);
  });
  return copy;
}

/** Folders to look in: the project's around dir, then the user's. */
function places(own, dir) {
  const out = [];
  for (let d = dir; d && path.isAbsolute(d); d = path.dirname(d)) {
    const p = path.join(d, ".maeve", "layouts");
    if (fs.existsSync(p)) out.push({ dir: p, from: path.basename(d) });
    if (d === path.dirname(d)) break;
  }
  return [...out, { dir: own, from: "yours" }];
}

function list(own, dir) {
  const seen = new Map();
  for (const p of places(own, dir)) {
    let names = [];
    try {
      names = fs.readdirSync(p.dir);
    } catch {
      /* none */
    }
    for (const f of names.filter((n) => n.endsWith(".json")).sort()) {
      const name = f.slice(0, -5);
      if (!seen.has(name)) seen.set(name, { name, from: p.from, file: path.join(p.dir, f) });
    }
  }
  return [...seen.values()];
}

function save(own, name, layout, base) {
  if (!okName(name)) throw new Error(`"${name}" can't be a layout's name`);
  fs.mkdirSync(own, { recursive: true });
  const file = path.join(own, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(portable(layout, base), null, 2)}\n`);
  return file;
}

/** {layout, commands}: what to build for the folder base, and what it is going to run. */
function load(own, name, base, dir = base) {
  const hit = list(own, dir).find((l) => l.name === name);
  if (!hit) throw new Error(`no layout is called "${name}"`);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(hit.file, "utf8"));
  } catch (e) {
    throw new Error(`${hit.file}: ${e.message}`);
  }
  const layout = placed(data, base);
  const commands = [];
  each(layout, (l) => commands.push(...RUNS.map((k) => l[k]).filter(Boolean)));
  return { layout, commands: [...new Set(commands)], from: hit.from };
}

module.exports = { list, save, load, portable, placed };
