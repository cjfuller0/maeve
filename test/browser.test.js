const test = require("node:test");
const assert = require("node:assert/strict");
const load = require("./bundle");
const { toUrl } = load("browser.js", { window: {}, document: {} });

test("what is typed in the address bar becomes a URL", () => {
  for (const [typed, url] of [
    ["3000", "http://localhost:3000"], [":5173/app", "http://localhost:5173/app"], ["localhost:80/x", "http://localhost:80/x"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080"], ["example.com/a?b", "https://example.com/a?b"], ["https://a.b", "https://a.b"],
    ["", "about:blank"], ["/tmp/a b.html", "file:///tmp/a%20b.html"],
    ["how to exit vim", "https://duckduckgo.com/?q=how%20to%20exit%20vim"], ["javascript:alert(1)", "https://duckduckgo.com/?q=javascript%3Aalert(1)"],
  ]) assert.equal(toUrl(typed), url, typed);
});
