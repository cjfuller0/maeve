const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { install, openCodePlugin } = require("../src/main/agent-hooks");
const { openCodeMessages } = require("../src/cli/maeve");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-"));

test("opencode's wrapper: adds the plugin only where OpenCode can take one at once", () => {
  const [bin, real, home] = ["it's bin", "real", "home"].map((d) => path.join(base, d));
  for (const d of [bin, real, home]) fs.mkdirSync(d);
  install(bin, path.join(bin, "maeve"));
  fs.writeFileSync(path.join(real, "opencode"), '#!/bin/sh\necho "$OPENCODE_CONFIG_CONTENT|$*"\n', { mode: 0o755 });
  const run = (env = {}) => execFileSync(path.join(bin, "opencode"), ["run", "a b"], { encoding: "utf8", env: { PATH: `${bin}:${real}:/usr/bin:/bin`, HOME: home, MAEVE_SURFACE: "abc123", ...env } }).trim();
  assert.equal(run(), "|run a b", "it would install packages first");
  fs.mkdirSync(path.join(home, ".config/opencode/node_modules/@opencode-ai/plugin"), { recursive: true });
  const [config, args] = run().split("|");
  assert.equal(args, "run a b");
  assert.equal(new URL(JSON.parse(config).plugin[0]).protocol, "file:");
  assert.ok(fs.existsSync(decodeURI(JSON.parse(config).plugin[0].slice(7))));
  assert.equal(run({ OPENCODE_CONFIG_CONTENT: "{}" }), "{}|run a b", "the user's own stays");
  assert.equal(run({ MAEVE_SURFACE: "" }), "|run a b");
  assert.equal(run({ MAEVE_AGENT_HOOKS: "0" }), "|run a b");
});

test("opencode's plugin: turns, questions, and nothing for a subagent", async () => {
  const log = path.join(base, "said");
  const maeve = path.join(base, "fake maeve");
  fs.writeFileSync(maeve, `#!/bin/sh\ncat >> '${log}'; echo >> '${log}'\n`, { mode: 0o755 });
  const file = path.join(base, "plugin.mjs");
  fs.writeFileSync(file, openCodePlugin(maeve));
  process.env.MAEVE_SURFACE = "abc123";
  const client = { session: { get: async ({ path: { id } }) => ({ data: id === "kid" ? { parentID: "top" } : {} }) } };
  const { event } = await (await import(`file://${file}`)).MaeveStatus({ client });
  const send = (type, properties) => event({ event: { type, properties } });
  await send("session.status", { sessionID: "top", status: { type: "busy" } });
  await send("session.status", { sessionID: "top", status: { type: "busy" } });
  await send("session.idle", { sessionID: "kid" });
  await send("permission.asked", { id: "p1", sessionID: "kid", permission: "bash" });
  await send("session.status", { sessionID: "top", status: { type: "busy" } });
  await send("permission.replied", { requestID: "p1", sessionID: "kid" });
  await send("message.part.updated", { part: { type: "text", text: "It works." } });
  await send("session.idle", { sessionID: "top" });
  const said = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(said.map((s) => s.event), ["working", "asks", "working", "done"]);
  assert.equal(said[3].text, "It works.");
  assert.deepEqual(openCodeMessages(said[1], "x").map((m) => [m.cmd, m.value || m.body]), [["set-status", "Needs input"], ["notify", "Wants permission: bash"]]);
  assert.deepEqual(openCodeMessages({ event: "?" }, "x"), []);
});
