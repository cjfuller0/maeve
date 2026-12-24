// Whether tests fail on this computer: from the commands that ran them, in a terminal or by
// an agent, and what those printed.
"use strict";

const KEEP_MS = 12 * 3600_000; // an older failure says little about now

// what can stand before the command itself
const BEFORE = /^(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+|(?:env|time|sudo|nice|exec|npx|bunx|command)\s+|timeout\s+(?:-\S+\s+(?:\d\S*\s+)?)*\d\S*\s+|(?:pnpm|yarn|npm)\s+exec\s+(?:--\s+)?|(?:uv|poetry|pipenv|pdm|hatch)\s+run\s+|bundle\s+exec\s+)/;
const TEST = new RegExp(`^(?:${[
  "(?:npm|pnpm|yarn|bun)\\s+(?:(?:run|-s|--silent)\\s+)*(?:test|t)(?::[\\w:-]+)?(?=\\s|$)",
  "node\\s+(?:-\\S+\\s+)*--test(?=\\s|$)",
  "(?:\\S*/)?(?:pytest|jest|vitest|mocha|ava|tox|nox|rspec|phpunit|ctest)(?=\\s|$)",
  "(?:\\S*/)?python[\\d.]*\\s+-m\\s+(?:pytest|unittest)(?=\\s|$)",
  "cargo\\s+(?:\\+\\S+\\s+)?(?:test|nextest\\s+run)(?=\\s|$)",
  "(?:go|deno|dotnet|swift|mix|just|rake|(?:\\S*/)?rails)\\s+test(?=\\s|$)",
  "playwright\\s+test(?=\\s|$)", "cypress\\s+run(?=\\s|$)",
  "make\\s+(?:test|check)(?=\\s|$)",
  "(?:mvn|(?:\\./)?mvnw|gradle|(?:\\./)?gradlew)\\s+(?:\\S+\\s+)*(?:test|check|verify)(?=\\s|$)",
].join("|")})`);
const NOT = /\s(?:--version|--help|-h|--list(?:Tests)?|--collect-only|--co|--no-run|--watch(?:All)?)(?=\s|$)/;

// how many failed, as the usual tools sum it up; each with a line for none as well
const SUMS = [
  /(?:^|\s)(?:#|ℹ)\s+fail\s+(\d+)(?=\s|$)/gm, // node; agents often put its lines on one
  /^\s*Tests:?\s+(?:.*?\b(\d+)\s+failed\b)?.*\b(?:passed|failed|total)\b.*$/gm, // jest, vitest
  /^=*\s*(?:(\d+)\s+failed\b)?.*?\b(?:\d+\s+(?:passed|failed|errors?))\b.*\bin\s+[\d.:]+\s*m?s?.*$/gm, // pytest
  /^test result: \w+\.\s+\d+\s+passed;\s+(\d+)\s+failed/gm, // cargo
  /^\s+(\d+)\s+failing\s*$/gm, // mocha
  /^\d+ examples?, (\d+) failures?/gm, // rspec
  /^\s+(\d+)\s+failed\s*$/gm, // playwright
  /^\s*(?:Failed|Passed)!\s+-\s+Failed:\s+(\d+)/gm, // dotnet
];
const BAD = /^(?:not ok \d|--- FAIL:|FAIL(?:\s|$)|FAILED\b|FAILURES!)/m;
const GOOD = /^(?:ok\s+\S+\s+[\d.(]|OK\b|PASS$|\s+\d+ passing\b|\s+\d+ passed\b)/m;

const plain = (s) => String(s || "").replace(/\x1b\[[\d;?]*[a-zA-Z]/g, "");

/** The test commands in a shell command: [{core, whole, last}]. core: without what's around
 * it, or where the program is; whole: nothing says which tests; last: the exit code is its own. */
function testCommands(command) {
  const text = String(command || "")
    .replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[^]*?\n\s*\1\b/g, "").replace(/\\\n/g, " ");
  const parts = text.split(/(&&|\|\||[;\n|]|(?<![<>\d])&(?![>\d]))/);
  const out = [];
  for (let i = 0; i < parts.length; i += 2) {
    let s = parts[i].trim().replace(/^[({]\s*/, "");
    for (let m; (m = s.match(BEFORE)); ) s = s.slice(m[0].length);
    s = s.replace(/\s*\d*(?:>>?|<)\s*(?:&\d|\S+)/g, "").replace(/\s*[)}]\s*$/, "").replace(/\s+/g, " ").trim();
    const m = s.match(TEST);
    if (!m || NOT.test(` ${s}`)) continue;
    const args = s.slice(m[0].length).split(" ").filter((a) => a && !a.startsWith("-") && a !== "./...");
    out.push({ core: s.replace(/^\S*\/(?=\S)/, "").slice(0, 200), whole: !args.length, last: !parts.slice(i + 1).some((p) => /\S/.test(p)) });
  }
  return out;
}

/** What a finished command says about the tests: {core, whole, ok, count} or null when it ran
 * none, or doesn't say. code: its exit code, or null. */
function readRun(command, output, code) {
  const ran = testCommands(command);
  if (!ran.length || [126, 127, 130, 137, 143].includes(code)) return null;
  const text = plain(output).slice(-200_000);
  let count = 0;
  let summed = false;
  for (const re of SUMS) {
    for (const m of text.matchAll(re)) {
      summed = true;
      count += Number(m[1] || 0);
    }
  }
  const run = ran[ran.length - 1];
  const { core } = run;
  const whole = ran.some((r) => r.whole);
  if (count || BAD.test(text)) return { core, whole, ok: false, count: count || null };
  // the tests may pass and the command still fail: on coverage, say
  if (run.last && code) return { core, whole, ok: false, count: null };
  if (summed || GOOD.test(text) || (run.last && code === 0)) return { core, whole, ok: true, count: 0 };
  return null;
}

/** The latest result of each test command. */
class TestRuns {
  constructor() {
    this.map = new Map();
  }

  /** Whether it was one. */
  add(command, output, code, t = Date.now()) {
    const run = readRun(command, output, code);
    if (!run) return false;
    this.map.delete(run.core);
    this.map.set(run.core, { ...run, t });
    if (this.map.size > 40) this.map.delete(this.map.keys().next().value);
    return true;
  }

  list() {
    return [...this.map.values()];
  }
}

/** The latest failure that nothing since has put right, or null. runs: of all that work on
 * the same thing; passedAt: when CI last passed. */
function failing(runs, now = Date.now(), passedAt = 0) {
  const fixed = (f) => runs.some((p) => p.ok && p.t > f.t && (p.whole || p.core === f.core || f.core.startsWith(`${p.core} `)));
  return runs.filter((f) => !f.ok && now - f.t < KEEP_MS && f.t > passedAt && !fixed(f)).sort((a, b) => b.t - a.t)[0] || null;
}

module.exports = { TestRuns, testCommands, readRun, failing };
