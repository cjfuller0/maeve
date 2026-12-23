// "Open files in": the user's own editor for paths clicked in a terminal.
"use strict";

const IN_TERMINAL = new Set(["vi", "vim", "nvim", "nano", "hx", "helix", "micro", "kak", "emacs", "ne", "joe", "less", "bat"]);
// how editors take a line, for a setting that only names the program
const LINE = [
  [/^(code|code-insiders|codium|cursor|windsurf|positron)$/, (f, l) => ["-g", `${f}:${l}`]],
  [/^(zed|zeditor|subl|hx|helix)$/, (f, l) => [`${f}:${l}`]],
  [/^(vi|vim|nvim|nano|emacs|kak|joe|micro)$/, (f, l) => [`+${l}`, f]],
  [/^(idea|pycharm|webstorm|goland|clion|rubymine|phpstorm|rustrover|kate)$/, (f, l) => ["--line", String(l), f]],
];

const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** {command, terminal}: shell code that opens the file, and whether it needs a terminal.
 * With {file} (and {line}) in the setting they go there; else where that editor wants them. */
function editorCommand(setting, file, line = 0) {
  const text = setting.trim();
  const words = text.split(/\s+/);
  const name = words[0].split("/").pop();
  const terminal = IN_TERMINAL.has(name) && !(name === "emacs" && !words.includes("-nw"));
  if (text.includes("{file}")) {
    return { command: text.replaceAll("{file}", () => quote(file)).replaceAll("{line}", String(line || 1)), terminal };
  }
  const how = line > 0 && LINE.find(([re]) => re.test(name))?.[1];
  return { command: `${text} ${(how ? how(file, line) : [file]).map(quote).join(" ")}`, terminal };
}

module.exports = { editorCommand };
