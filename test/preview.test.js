const test = require("node:test");
const assert = require("node:assert/strict");
const load = require("./bundle");
const { beside, isMarkdown, mediaType } = load("preview.js", { window: {}, document: { implementation: {} } });

test("links in a page mean files beside it, or nothing here", () => {
  const cases = [
    ["b.md", "/a/docs/b.md"], ["./img/x%20y.png", "/a/docs/img/x y.png"], ["../README.md#top", "/a/README.md"], ["/etc/hosts", "/etc/hosts"], ["../../../../x", "/x"],
    ["https://x.y/z.png", null], ["//x.y/z.png", null], ["javascript:alert(1)", null], ["#top", null], ["%zz.md", "/a/docs/%zz.md"],
  ];
  for (const [link, want] of cases) assert.equal(beside("/a/docs", link), want, link);
  assert.equal(beside("~/docs", "b.md"), "~/docs/b.md");
  assert.deepEqual([isMarkdown("/a/README.MD"), isMarkdown("/a/md"), isMarkdown("x.mdx.js")], [true, true, false]);
  assert.deepEqual([mediaType("a.PNG"), mediaType("a.constructor"), mediaType("a.txt")], ["image/png", null, null]);
});
