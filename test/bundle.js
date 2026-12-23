// Loads one of the window's modules (ES modules meant for the browser) in node.
const path = require("path");
const { buildSync } = require("esbuild");

module.exports = function load(name, globals = {}) {
  const { outputFiles } = buildSync({
    entryPoints: [path.join(__dirname, "..", "src", "renderer", name)], bundle: true, write: false, format: "cjs", platform: "node",
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", ...Object.keys(globals), outputFiles[0].text)(module, module.exports, require, ...Object.values(globals));
  return module.exports;
};
