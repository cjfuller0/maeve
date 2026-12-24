const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

// asks with a menu that arrows move and Enter picks, then takes prompts
const FAKE = `#!/bin/bash
draw() { printf '\\e[2J\\e[H Bash command\\n\\n   rm -rf build\\n\\n Do you want to proceed?\\n'; i=0; for o in Yes "Yes, always" No; do [ $i = $at ] && printf ' \\xe2\\x9d\\xaf' || printf '  '; i=$((i+1)); printf ' %s. %s\\n' $i "$o"; done; }
at=0; draw; while IFS= read -rsn1 k; do
  case "$k" in $'\\e') read -rsn2 r; [ "$r" = '[B' ] && at=$((at+1)); [ "$r" = '[A' ] && at=$((at-1)); draw;; '') break;; esac; done
printf '\\e[2J\\e[Hchose %s\\n' $at
while IFS= read -r line; do echo "got: $line"; done
`;

test("an agent is answered and told what to do from a phone", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  const bin = path.join(dirs.base, "codex");
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const { app, win } = await launch(dirs, { MAEVE_PHONE_ADDRESS: "127.0.0.1" });
  win.setDefaultTimeout(12_000);
  try {
    await waitForText(win, /\$ /);
    await win.evaluate(() => { window.__maeve.cur.name = "build it"; window.__maeve.newWorkspace({ name: "a shell", select: false }); });
    await type(win, `${bin}\r`);
    await win.waitForFunction(() => window.__maeve.allWs().flatMap((ws) => ws.panes).some((p) => p.asking));
    await win.evaluate(() => window.__maeve.changeSettings({ "phone-port": 1024 + Math.floor(Math.random() * 40000) }));
    await win.evaluate(() => window.__maeve.command("phone"));
    await win.click(".ph button >> text=Local Network");
    await win.waitForSelector(".ph-qr");
    await win.screenshot({ path: path.join(dirs.base, "phone-dialog.png") });
    fs.writeFileSync(path.join(dirs.base, "qr.png"), Buffer.from((await win.evaluate(() => document.querySelector(".ph-qr").toDataURL())).split(",")[1], "base64"));
    const { url } = await win.evaluate(() => window.maeve.phone());

    const coming = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, url) => void new BrowserWindow({ width: 390, height: 780, show: false, webPreferences: { partition: "phone" } }).loadURL(url), url);
    const phone = await coming;
    phone.setDefaultTimeout(12_000);
    await phone.setViewportSize({ width: 390, height: 780 }); // a second window has no size without a display
    const errors = [];
    phone.on("pageerror", (e) => errors.push(e.message));
    phone.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await phone.waitForSelector(".card.asks >> text=Do you want to proceed?");
    assert.equal(new URL(phone.url()).hash, "", "the secret isn't left in the address");
    assert.ok(!(await phone.textContent("#list")).includes("a shell"));
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await phone.screenshot({ path: path.join(dirs.base, "phone-ask.png") });
    await phone.click("button.go >> text=3. No");
    await win.waitForFunction(() => /chose 2/.test(window.__maeve.allWs()[0].panes[0].text()));

    await phone.click(".top >> text=build it");
    await phone.waitForSelector("#one pre >> text=chose 2");
    await phone.fill("textarea", "now the docs");
    await phone.click("button.go >> text=Send");
    await phone.waitForSelector("#one pre >> text=got: now the docs");
    await phone.screenshot({ path: path.join(dirs.base, "phone-one.png") });
    console.log("screenshots:", dirs.base);

    // a new link ends the old one
    await win.click(".ph button >> text=New Link");
    await phone.waitForSelector("#state.bad >> text=no longer valid");
    assert.deepEqual(errors.filter((e) => !/401/.test(e)), []);
    await win.click(".ph button >> text=Turn Off");
    await win.waitForSelector(".ph button >> text=Tailscale");
    await assert.rejects(fetch(url));
  } finally {
    await app.close();
  }
});
