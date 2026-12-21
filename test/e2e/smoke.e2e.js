const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

test("launch, type in a terminal, quit", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  await type(win, "echo hello-$((6*7))\r");
  await waitForText(win, /hello-42/);
  await win.screenshot({ path: path.join(dirs.base, "smoke.png") });
  console.log("screenshot:", path.join(dirs.base, "smoke.png"));
  await app.close();
  assert.ok(fs.existsSync(path.join(dirs.state, "session.json")));
});
