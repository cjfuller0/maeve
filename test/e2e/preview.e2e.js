const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { launch, tempDirs, waitForText } = require("./harness");

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
const PDF = `%PDF-1.1
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>`;
const DOC = `---
title: Plan
---
# The plan

Go to [the end](#the-end), [other](sub/other.md) or [the web](https://example.com/x).

![local](sub/dot.png) ![remote](https://example.com/badge.png)

<script>window.hacked = 1</script><img src=x onerror="window.hacked = 2"><p style="position:fixed" id="x" class="dlg-back">raw</p>

- [x] done
- [ ] open

\`\`\`js
const needle = "text";
\`\`\`

\`\`\`mermaid
graph TD; A[Start<br>here]-->B{needle?};
\`\`\`

\`\`\`mermaid
graph TD; A[[[
\`\`\`

${"filler\n\n".repeat(60)}
## The end

needle again
`;

test("markdown, diagrams and pictures in the files pane", { timeout: 60_000 }, async () => {
  const dirs = tempDirs();
  const at = (...p) => path.join(dirs.work, ...p);
  fs.mkdirSync(at("sub"));
  fs.writeFileSync(at("plan.md"), DOC);
  fs.writeFileSync(at("sub", "other.md"), "# Other page\n");
  fs.writeFileSync(at("sub", "dot.png"), Buffer.from(PNG, "base64"));
  fs.writeFileSync(at("a.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/></svg>');
  fs.writeFileSync(at("doc.pdf"), PDF);
  const { app, win } = await launch(dirs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));
  win.setDefaultTimeout(8000);
  await waitForText(win, /\$ /);
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const open = (f, line = 0) => win.evaluate(([f, line]) => void window.__maeve.openFile(f, line), [f, line]);
  await open(at("plan.md"));
  await win.waitForSelector(".md h1 >> text=The plan");
  await win.waitForSelector(".md img.md-diagram", { timeout: 20_000 });
  await win.waitForSelector(".md .md-wrong");
  await win.waitForSelector(".md .tok-keyword >> text=const");
  const page = await win.evaluate(() => {
    const m = document.querySelector(".md");
    return {
      hacked: window.hacked, scripts: m.querySelectorAll("script, [onerror], [style], .dlg-back").length, front: m.querySelector(".md-front").textContent.trim(),
      pic: m.querySelector("img[alt=local]").naturalWidth, away: m.querySelectorAll(".md-noimg").length, boxes: m.querySelectorAll("input:checked").length,
      drawn: m.querySelector(".md-diagram").complete && m.querySelector(".md-diagram").naturalWidth > 20,
    };
  });
  assert.deepEqual(page, { hacked: undefined, scripts: 0, front: "title: Plan", pic: 2, away: 2, boxes: 1, drawn: true });
  await win.screenshot({ path: path.join(dirs.base, "md.png") });
  console.log("screenshot:", path.join(dirs.base, "md.png"));

  // find, in the page
  await win.evaluate(() => window.__maeve.command("find"));
  await win.fill(".find-input", "needle");
  assert.equal(await win.evaluate(() => CSS.highlights.get("found").size), 2);
  await win.press(".find-input", "Shift+Enter");
  await win.waitForFunction(() => document.querySelector(".md").scrollTop > 300);
  await win.press(".find-input", "Escape");
  assert.equal(await win.evaluate(() => CSS.highlights.has("found")), false);

  // links; and it follows the file, without losing the place
  await win.evaluate(() => (document.querySelector(".md").scrollTop = 0));
  await win.click(".md a >> text=the end");
  await win.waitForFunction(() => document.querySelector(".md").scrollTop > 300);
  const top = await win.evaluate(() => document.querySelector(".md").scrollTop);
  fs.writeFileSync(at("plan.md"), DOC.replace("needle again", "changed on disk"));
  await win.waitForSelector(".md >> text=changed on disk");
  assert.ok(Math.abs(await win.evaluate(() => document.querySelector(".md").scrollTop) - top) < 40);
  await win.click(".files .set-btn >> text=Edit");
  await win.waitForSelector(".cm-content");
  await win.keyboard.type("typed ");
  await win.click(".files .set-btn >> text=Preview");
  await win.waitForSelector(".md >> text=typed");
  await win.evaluate(() => window.__maeve.cur.focused.save());
  await win.waitForFunction(() => !window.__maeve.cur.focused.dirty);
  await win.click(".md a >> text=other");
  await win.waitForSelector(".md h1 >> text=Other page");

  // in a narrow pane the tree is above the page, which keeps its width
  const room = () => win.evaluate(() => { const [t, m, f] = [".fl-tree", ".md", ".files"].map((c) => document.querySelector(c).getBoundingClientRect()); return [m.width / f.width > 0.9, t.bottom <= m.top + 1, m.height > 100]; });
  // by its share, not the window's size alone: a screen can be small (1024 on CI's Macs)
  const share = (x) => win.evaluate((x) => { const { cur } = window.__maeve; cur.setShare(cur.panes.find((p) => p.kind === "files"), x, x); }, x);
  await share(0.75);
  await win.waitForFunction(() => document.querySelector(".files").offsetWidth > 480);
  assert.deepEqual((await room()).slice(0, 2), [false, false]);
  await share(0.5);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700));
  await win.waitForFunction(() => document.querySelector(".files").offsetWidth < 380);
  assert.deepEqual(await room(), [true, true, true]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 850));

  // pictures; a line in a Markdown file is a line in its source
  await open(at("sub", "dot.png"));
  await win.waitForSelector(".media-size >> text=2 × 3");
  await open(at("a.svg"));
  await win.waitForSelector(".media-size >> text=40 × 30");
  await win.click(".files .set-btn >> text=Edit");
  await win.waitForSelector(".cm-content >> text=rect");
  await open(at("plan.md"), 3);
  await win.waitForSelector(".cm-content >> text=The plan");
  await open(at("doc.pdf"));
  await win.waitForFunction(() => window.__maeve.cur.panes.some((p) => p.kind === "browser" && p.url.endsWith("doc.pdf") && !p.loading));
  assert.equal(await win.evaluate(() => document.querySelector(".br-fail")), null);
  assert.deepEqual(errors, []);
  await app.close();
});
