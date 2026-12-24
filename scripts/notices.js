// Writes THIRD-PARTY-NOTICES.md: the licence of every package that ends up in the app.
//   node scripts/notices.js
// Bundled into the page by esbuild (its metafile says which), or packed as they are.
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-notices-"));
const dirs = new Set();
for (const entry of ["app", "diagrams"]) {
  const meta = path.join(tmp, `${entry}.json`);
  execFileSync(path.join(root, "node_modules/.bin/esbuild"), [`src/renderer/${entry}.js`, "--bundle", "--format=iife", "--loader:.css=css", "--log-level=error", `--outfile=${path.join(tmp, `${entry}.js`)}`, `--metafile=${meta}`], { cwd: root });
  for (const file of Object.keys(JSON.parse(fs.readFileSync(meta, "utf8")).inputs)) {
    const m = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (m) dirs.add(m[1]);
  }
}
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")).packages;
for (const [dir, p] of Object.entries(lock)) if (dir && !p.dev && !p.optional && !p.peer) dirs.add(dir);
fs.rmSync(tmp, { recursive: true });

const found = [...dirs].filter((d) => fs.existsSync(path.join(root, d, "package.json"))).map((dir) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, dir, "package.json"), "utf8"));
  const file = fs.readdirSync(path.join(root, dir)).find((f) => /^(licen[sc]e|copying)(\.|-|$)/i.test(f));
  return { name: pkg.name, version: pkg.version, licence: pkg.license || "not stated", text: file ? fs.readFileSync(path.join(root, dir, file), "utf8").trim() : null };
});
const byText = new Map();
for (const p of found.sort((a, b) => a.name.localeCompare(b.name))) {
  const key = p.text || `Licence: ${p.licence} (the package has no licence file).`;
  byText.set(key, [...(byText.get(key) || []), p]);
}
fs.writeFileSync(path.join(root, "THIRD-PARTY-NOTICES.md"), `# Third-party notices

Written by \`node scripts/notices.js\`. Maeve contains the work of others, under their licences:

- Electron, Chromium and Node.js: their licences come with the app (\`LICENSE.electron.txt\`, \`LICENSES.chromium.html\`).
- Colour themes from Ghostty's collection, most of them from iTerm2-Color-Schemes (MIT, https://github.com/mbadolato/iTerm2-Color-Schemes).
- Vendor marks from simple-icons (CC0). The marks themselves are trademarks of their owners, who have nothing to do with Maeve.

${[...byText].map(([text, ps]) => `## ${[...new Set(ps.map((p) => `${p.name} ${p.version} (${typeof p.licence === "string" ? p.licence : p.licence.type})`))].join(", ")}\n\n\`\`\`\n${text}\n\`\`\``).join("\n\n")}
`);
console.log(`${found.length} packages; licences: ${[...new Set(found.map((p) => p.licence))].join(", ")}`);
