// Reads `git diff` output, for the review pane.

/** [{path, from, status, added, removed, binary, hunks: [{head, lines: [{kind, text, old, now}]}]}] */
function parseDiff(text) {
  const files = [];
  let f = null;
  let h = null;
  let left = [0, 0]; // lines of the hunk still to come: a removed "-- x" looks like a header
  let old = 0;
  let now = 0;
  const name = (s) => {
    const q = s.match(/^"(.*)"$/);
    const plain = q ? q[1].replace(/\\([\\"tn])/g, (_, c) => ({ t: "\t", n: "\n" })[c] || c) : s.replace(/\t$/, "");
    return plain === "/dev/null" ? null : plain.replace(/^[ab]\//, "");
  };
  for (const line of text.split("\n")) {
    if (h && (left[0] > 0 || left[1] > 0)) {
      const kind = { "+": "add", "-": "del", " ": "same", "": "same" }[line[0] || ""];
      if (kind) {
        h.lines.push({ kind, text: line.slice(1), old: kind === "add" ? null : old++, now: kind === "del" ? null : now++ });
        if (kind !== "add") left[0]--;
        if (kind !== "del") left[1]--;
        if (kind === "add") f.added++;
        if (kind === "del") f.removed++;
        continue;
      }
    }
    let m;
    if (line.startsWith("diff --git ")) {
      m = line.match(/^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/);
      f = { path: m?.[2] || line.slice(11), from: null, status: "changed", added: 0, removed: 0, binary: false, hunks: [] };
      files.push(f);
      h = null;
    } else if (!f) continue;
    else if ((m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/))) {
      old = +m[1];
      now = +m[3];
      left = [+(m[2] ?? 1), +(m[4] ?? 1)];
      f.hunks.push(h = { head: m[5], lines: [] });
    } else if (h) continue; // "\ No newline at end of file"
    else if (line.startsWith("new file")) f.status = "new";
    else if (line.startsWith("deleted file")) f.status = "deleted";
    else if (line.startsWith("rename from ")) Object.assign(f, { from: name(line.slice(12)), status: "renamed" });
    else if (line.startsWith("rename to ")) f.path = name(line.slice(10));
    else if (line.startsWith("+++ ")) f.path = name(line.slice(4)) || f.path;
    else if (line.startsWith("--- ")) f.path = name(line.slice(4)) || f.path;
    else if (/^Binary files|^GIT binary/.test(line)) f.binary = true;
  }
  return files;
}

/** What an agent is told about review comments: [{path, line, code, text}]. */
function reviewMessage(comments) {
  const one = (c) => `- ${c.path}:${c.line}${c.gone ? " (removed line)" : ""} \`${c.code.trim().slice(0, 120)}\`\n  ${c.text.replace(/\n/g, "\n  ")}`;
  return `Please address ${comments.length === 1 ? "this review comment" : "these review comments"} on your changes:\n\n${comments.map(one).join("\n")}`;
}

/** Text to paste into a terminal: nothing in it may end the paste or press a key. */
const pasteable = (text) => text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

/** What the agent that made the changes is told of another's review. */
function opinionMessage(name, text) {
  const clean = pasteable(text);
  return `${name} reviewed your changes. It may be wrong: check each point, fix what is right, and say which ones you disagree with and why.\n\n${clean}`;
}

module.exports = { parseDiff, reviewMessage, opinionMessage, pasteable };
