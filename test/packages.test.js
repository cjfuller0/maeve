const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-")));

test("a package manager's maeve command finds its app through links", () => {
  const dir = temp();
  const mac = process.platform === "darwin";
  const app = path.join(dir, "it is here", mac ? "Maeve.app/Contents" : "maeve");
  const cli = path.join(app, mac ? "Resources" : "resources", "app.asar.unpacked/src/cli");
  const bin = path.join(app, mac ? "MacOS/Maeve" : "maeve");
  fs.mkdirSync(cli, { recursive: true }); fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.copyFileSync(path.join(root, "src/cli/launcher.sh"), path.join(cli, "launcher.sh"));
  fs.writeFileSync(path.join(cli, "maeve.js"), "");
  fs.writeFileSync(bin, '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE" "$@"\n', { mode: 0o755 });
  fs.symlinkSync(path.join(cli, "launcher.sh"), path.join(dir, "one"));
  fs.symlinkSync("one", path.join(dir, "maeve"));
  assert.equal(execFileSync(path.join(dir, "maeve"), ["send", "x", "a b"], { encoding: "utf8" }).trim(), `1 ${path.join(cli, "maeve.js")} send x a b`);
  assert.equal(execFileSync(path.join(dir, "maeve"), ["."], { encoding: "utf8", cwd: dir }), "", "a folder: opened quietly");
  const up = spawnSync(path.join(dir, "maeve"), ["update"], { encoding: "utf8" });
  assert.deepEqual([up.status, /package manager/.test(up.stderr)], [2, true]);
});

test("the cask and the AUR package name this release's files by their sums", () => {
  const dir = temp();
  const make = () => execFileSync(process.execPath, [path.join(root, "scripts/packages.js"), "1.2.3", dir], { stdio: "pipe" });
  assert.throws(make, /is missing/);
  for (const f of ["mac-arm64.zip", "mac-x64.zip", "linux-x64.tar.gz"]) fs.writeFileSync(path.join(dir, `Maeve-${f}`), f);
  make();
  const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
  assert.match(read("maeve.rb"), /version "1\.2\.3"\n {2}sha256 arm: {3}"[0-9a-f]{64}",\n {9}intel: "[0-9a-f]{64}"/);
  assert.match(read("PKGBUILD"), /arch=\(x86_64\)[\s\S]*sha256sums_x86_64=\([0-9a-f]{64}\)/);
  assert.doesNotMatch(read("PKGBUILD"), /aarch64/);
  fs.writeFileSync(path.join(dir, "Maeve-linux-arm64.tar.gz"), "arm");
  make();
  assert.match(read("PKGBUILD"), /arch=\(x86_64 aarch64\)[\s\S]*sha256sums_aarch64=/);
});
