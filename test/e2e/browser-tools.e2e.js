const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const { execFileSync } = require("child_process");
const { launch, tempDirs, waitForText } = require("./harness");

const PAGE = `<!doctype html><title>Links</title><style>body{margin:20px}</style><a href="#a" onclick="document.title='A'">first</a>
<button onclick="document.title='B'">second</button><button style="display:none">hidden</button><p>${"x<br>".repeat(100)}</p><a href="#z">far below</a>`;

test("the browser's hints, sizes, certificates and sign-in", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const { app, win } = await launch(dirs);
  win.setDefaultTimeout(9000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  // a key that moves the focus into the page may never be confirmed to Playwright
  const key = (k) => Promise.race([win.keyboard.press(k), new Promise((r) => setTimeout(r, 500))]);
  const until = (f, arg) => win.waitForFunction(f, arg);

  const keyFile = path.join(dirs.base, "k.pem"), crt = path.join(dirs.base, "c.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", crt, "-days", "2", "-subj", "/CN=localhost"], { stdio: "ignore" });
  const answer = (req, res) => {
    if (req.url === "/secret" && req.headers.authorization !== `Basic ${Buffer.from("me:pw").toString("base64")}`) return res.writeHead(401, { "www-authenticate": 'Basic realm="Den"' }).end("no");
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/secret" ? "<title>In</title>" : PAGE);
  };
  const plain = http.createServer(answer).listen(0, "127.0.0.1");
  const safe = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(crt) }, answer).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => setTimeout(r, 100));
    const url = `http://127.0.0.1:${plain.address().port}`;
    const title = (t) => until((t) => window.__maeve.cur.panes.find((p) => p.kind === "browser")?.view.getTitle() === t, t);
    await win.evaluate((u) => void window.__maeve.openBrowser(u), url);
    await until(() => window.__maeve.cur.panes.some((p) => p.kind === "browser" && p.shown && !p.loading));
    await win.evaluate(() => window.__maeve.cur.panes.find((p) => p.kind === "browser").hints());
    await win.waitForSelector(".hint");
    assert.deepEqual(await win.$$eval(".hint", (all) => all.map((e) => e.textContent)), ["f", "j"]); // not the hidden, nor what is below
    await key("j");
    await title("B");
    assert.equal(await win.$(".hint"), null);

    const inside = (js) => win.evaluate((js) => window.__maeve.cur.panes.find((p) => p.kind === "browser").view.executeJavaScript(js), js);
    await win.evaluate(() => window.__maeve.cur.panes.find((p) => p.kind === "browser").setSize("phone"));
    for (let i = 0; i < 40 && (await inside("innerWidth")) !== 390; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(Math.abs((await inside("innerWidth")) - 390) <= 1);
    assert.ok(Math.abs((await inside("innerHeight")) - 844) <= 2);
    await win.evaluate(() => window.__maeve.cur.panes.find((p) => p.kind === "browser").hints());
    await key("f");
    await title("A");
    await win.evaluate(() => window.__maeve.cur.panes.find((p) => p.kind === "browser").setSize("fit"));

    await win.evaluate((u) => void window.__maeve.cur.panes.find((p) => p.kind === "browser").go(u), `${url}/secret`);
    await win.waitForSelector(".dlg >> text=Den");
    await win.fill(".dlg-input", "me");
    await key("Enter");
    await win.waitForSelector(".dlg-input[type=password]");
    await win.fill(".dlg-input", "pw");
    await key("Enter");
    await title("In");

    await win.evaluate((u) => void window.__maeve.cur.panes.find((p) => p.kind === "browser").go(u), `https://localhost:${safe.address().port}/`);
    await win.click(".br-fail >> text=Open it anyway");
    await title("Links");
    assert.deepEqual(errors, []);
  } finally {
    plain.close();
    plain.closeAllConnections();
    safe.close();
    safe.closeAllConnections();
    await app.close();
  }
});
