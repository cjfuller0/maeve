const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Phone, addressOn } = require("../src/main/phone");

const v4 = (address, internal = false) => [{ family: "IPv4", address, internal }];

test("addressOn: only the network that was asked for", () => {
  const all = { lo: v4("127.0.0.1", true), docker0: v4("172.17.0.1"), wlan0: v4("192.168.1.20"), tailscale0: v4("100.101.2.3"), wan: v4("8.8.4.4") };
  assert.equal(addressOn("network", all), "192.168.1.20");
  assert.equal(addressOn("tailscale", all), "100.101.2.3");
  assert.equal(addressOn("tailscale", { wan: v4("100.20.1.1") }), null);
  assert.equal(addressOn("network", { docker0: v4("172.17.0.1"), wan: v4("8.8.4.4") }), null);
});

test("the phone's page: a secret for everything but itself, and only agents", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-unit-"));
  const asked = [];
  const panes = [{ pane: "a1", agent: "claude", name: "Claude", workspace: "w", state: "idle", cwd: "/secret" }, { pane: "b2", agent: null, workspace: "shell", state: "idle" }];
  const phone = new Phone({ dir, ask: async (m) => { asked.push(m); return m.cmd === "list" ? { ok: panes } : m.cmd === "read" ? { ok: { text: "screen" } } : m.text === "bad" ? { error: "busy" } : { ok: {} }; } });
  assert.equal(phone.status().url, null);
  await phone.set("network", 0, "127.0.0.1");
  const [base, secret] = phone.status().url.split("#");
  assert.equal(fs.statSync(path.join(dir, "phone-secret")).mode & 0o777, 0o600);
  const get = (p, key = secret, body) => fetch(new URL(p, base), { headers: { authorization: `Bearer ${key}` }, ...(body ? { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
  try {
    const page = await get("/", "");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
    for (const p of ["/api/agents", "/api/screen?pane=a1", "/nothing"]) assert.equal((await get(p, "wrong")).status, 401);
    assert.equal((await get("/api/prompt", "", { pane: "a1", text: "x" })).status, 401);
    assert.deepEqual(asked, [], "nobody was asked anything without the secret");

    assert.deepEqual(await (await get("/api/agents")).json(), [{ pane: "a1", workspace: "w", agent: "claude", name: "Claude", state: "idle" }]);
    assert.equal((await (await get("/api/screen?pane=a1")).json()).text, "screen");
    assert.equal((await get("/api/screen?pane=b2")).status, 409, "not a shell's");
    assert.equal((await get("/api/prompt", secret, { pane: "b2", text: "rm" })).status, 409);
    assert.ok(!asked.some((m) => m.pane === "b2"));
    assert.equal((await get("/api/prompt", secret, { pane: "a1", text: "go" })).status, 200);
    assert.deepEqual(asked.at(-1), { cmd: "prompt", pane: "a1", text: "go" });
    assert.deepEqual([(await get("/api/prompt", secret, { pane: "a1", text: "bad" })).status, (await get("/api/prompt", secret, "{")).status, (await get("/api/prompt", secret, "x".repeat(70_000))).status], [409, 400, 413]);
    assert.equal((await get("/../main/main.js")).status, 404);

    phone.renew();
    assert.equal((await get("/api/agents")).status, 401, "the old link is over");
    const taken = new Phone({ dir, ask: async () => ({}) });
    await taken.set("network", phone.port, "127.0.0.1");
    assert.match(taken.status().error, /taken/);
    await phone.set("off", 0);
    await assert.rejects(get("/"));
  } finally {
    phone.stop();
  }
});
