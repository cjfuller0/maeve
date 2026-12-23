// What a coding agent says it's doing, read off its terminal screen.
/** An agent's spinner line, bottom-most first: a glyph, the word or phrase, then a
 * timer in brackets ("✻ Nucleating… (12s · esc to interrupt)", "• Working (5s • esc to
 * interrupt)", "⠏ Thinking... (esc to cancel, 3s)"). */
function agentActivity(lines) {
  const spinner = /^\s*[^\p{L}\p{N}\s]{1,2}\s+(\p{Lu}[\p{L}'’ -]{1,40}?)\s*(…|\.\.\.|(?=\())\s*(?:\((.*?)(?:\)|$))?/u;
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = spinner.exec(lines[i]);
    if (!m) continue;
    // a spinner line has an ellipsis after the word, or a timer / interrupt hint after it
    if (m[2] || /esc to (interrupt|cancel)|\d+s\b/i.test(m[3] || "")) return m[1].trim();
  }
  // no word for it, but a way to stop it near the foot, as OpenCode and Cursor have
  if (lines.filter((l) => l.trim()).slice(-8).some((l) => /\besc (again )?(to )?interrupt\b|\bctrl\+c to stop\b/i.test(l))) return "Working";
  return null;
}

module.exports = { agentActivity };
