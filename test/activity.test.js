const test = require("node:test");
const assert = require("node:assert/strict");
const { agentActivity } = require("../src/shared/activity");

test("an agent's spinner word comes off its screen, and nothing else does", () => {
  const cases = [
    [["> fix the bug", "", "✻ Nucleating… (12s · ↓ 1.2k tokens · esc to interrupt)", "", "╭──╮", "│ > │", "╰──╯"], "Nucleating"],
    [["✳ Clauding… (esc to interrupt)"], "Clauding"],
    [["· Pondering…"], "Pondering"],
    [["• Working (5s • esc to inter", "rupt)"], "Working"],
    [["  ┃  Build  GPT-5", "  ▣▣▪⬝⬝  esc interrupt        ctrl+p commands"], "Working"],
    [["press esc to interrupt it, he said", ...Array(9).fill("more text")], null],
    [["• Working (5s • esc to interrupt)", "", "▌ "], "Working"],
    [["⠏ I'm Feeling Lucky (esc to cancel, 3s)"], "I'm Feeling Lucky"],
    [["✻ Old… (esc to interrupt)", "text", "✶ Newer… (2s)"], "Newer"],
    [["$ ls", "• README.md (2 KB)", "- Foo (bar)"], null],
    [["● Update(src/app.js)", "  ⎿ Updated src/app.js"], null],
    [["chris@arch ~ $ "], null],
  ];
  for (const [lines, want] of cases) assert.equal(agentActivity(lines), want, lines.join(" / "));
});
