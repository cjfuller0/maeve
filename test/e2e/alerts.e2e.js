const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText, type } = require("./harness");

// asks with a menu that arrows move and Enter picks, then waits for a prompt
const FAKE = `#!/bin/bash
draw() { printf '\\e[2J\\e[H Bash command\\n\\n   rm -rf %s\\n\\n Do you want to proceed?\\n' "$1"; i=0; for o in Yes "Yes, always" No; do [ $i = $at ] && printf ' \\xe2\\x9d\\xaf' || printf '  '; i=$((i+1)); printf ' %s. %s\\n' $i "$o"; done; }
ask() { at=0; draw "$1"; while IFS= read -rsn1 k; do
  case "$k" in $'\\e') read -rsn2 r; [ "$r" = '[B' ] && at=$((at+1)); [ "$r" = '[A' ] && at=$((at-1)); draw "$1";; '') break;; esac; done; }
ask build; printf '\\e[2J\\e[Hchose %s\\n' $at
sleep 2
ask dist; printf '\\e[2J\\e[Hthen %s\\n' $at
while IFS= read -r line; do echo "got: $line"; done
`;

test("agents that ask are answered from the notifications panel", { timeout: 90_000 }, async () => {
  const dirs = tempDirs();
  const bin = path.join(dirs.base, "codex");
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const { app, win } = await launch(dirs);
  await waitForText(win, /\$ /);
  await type(win, `${bin}\r`);
  await waitForText(win, /3\. No/);
  await win.evaluate(() => window.__maeve.newWorkspace({ name: "elsewhere" }));
  // no hooks: the screen alone says it
  await win.waitForFunction(() => window.__maeve.notes.length === 1);
  assert.equal(await win.textContent(".bell-count"), "1");
  await win.evaluate(() => window.__maeve.command("notifications"));
  assert.match(await win.textContent(".ask-text"), /rm -rf build[\s\S]*Do you want to proceed\?/);
  await win.screenshot({ path: path.join(dirs.base, "ask.png") });
  console.log("screenshot:", path.join(dirs.base, "ask.png"));

  // by key: the third choice, without leaving the workspace
  await win.keyboard.press("3");
  const other = () => win.evaluate(() => window.__maeve.allWs()[0].panes[0].text());
  await win.waitForFunction(() => /chose 2/.test(window.__maeve.allWs()[0].panes[0].text()));
  assert.equal(await win.evaluate(() => window.__maeve.cur.displayName()), "elsewhere");

  // a question that changed after it was shown: nothing is pressed
  await win.waitForFunction(() => window.__maeve.allWs()[0].panes[0].asking);
  await win.evaluate(() => {
    const p = window.__maeve.allWs()[0].panes[0];
    p.asking.question = { ...p.asking.question, text: "something older" };
    window.__maeve.checkQuestion = () => {};
    window.__maeve.alerts.fill();
  });
  await win.waitForFunction(() => /something older/.test(document.querySelector(".ask-text")?.textContent));
  await win.click(".ask-option >> nth=0");
  await win.waitForSelector(".ask-changed");
  assert.match(await other(), /Do you want to proceed/);
  await win.evaluate(() => { delete window.__maeve.checkQuestion; });
  await win.waitForFunction(() => /dist/.test(document.querySelector(".ask-text")?.textContent));
  await win.click(".ask-option >> nth=1");
  await win.waitForFunction(() => /then 1/.test(window.__maeve.allWs()[0].panes[0].text()));

  // finished: a reply goes to it as a prompt
  await win.evaluate(() => { const a = window.__maeve; a.notify(a.allWs()[0].panes[0], "", "All done"); });
  await win.waitForSelector(".note-reply", { timeout: 15_000 });
  await win.fill(".note-reply", "now the docs");
  await win.press(".note-reply", "Enter");
  await win.waitForFunction(() => /got: now the docs/.test(window.__maeve.allWs()[0].panes[0].text()));
  await app.close();
});
