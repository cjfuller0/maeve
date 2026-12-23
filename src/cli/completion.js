// `maeve completion SHELL`: what Tab offers after `maeve`. Maeve's own terminals load it
// by themselves (src/main/shell.js).
"use strict";
const { BY_KEY } = require("../shared/settings");

const SUB = {
  config: ["list", "get", "set", "reset", "edit", "path", "keys", "import-ghostty"], theme: ["list", "set"], split: ["right", "down"],
  layout: ["save", "open", "list", "tiled", "even-horizontal", "even-vertical", "main-horizontal", "main-vertical"], resize: ["left", "right", "up", "down"],
  browser: ["open", "goto", "back", "forward", "reload", "snapshot", "text", "click", "fill", "press", "eval", "wait", "console", "screenshot", "dblclick", "hover", "scroll", "get", "is", "network", "cookies", "dialog"],
  completion: ["bash", "zsh", "fish"], resume: ["set", "clear"],
};
const COMMANDS = [
  "attach", "browser", "clear-progress", "clear-status", "close", "completion", "config", "events", "focus", "help", "layout", "list", "log", "move", "new", "notify", "open",
  "read", "rename", "resize", "resume", "send", "set-progress", "set-status", "split", "swap", "tab", "teams", "theme", "toggle", "wait", "workspace", "worktree", "zoom",
];

const bash = () => `_maeve() {
  local cur=\${COMP_WORDS[COMP_CWORD]} words=
  if [ "$COMP_CWORD" = 1 ]; then words="${COMMANDS.join(" ")}"
  elif [ "$COMP_CWORD" = 2 ]; then
    case \${COMP_WORDS[1]} in
${Object.entries(SUB).map(([c, w]) => `      ${c}) words="${w.join(" ")}" ;;`).join("\n")}
    esac
  elif [ "$COMP_CWORD" = 3 ] && [ "\${COMP_WORDS[1]}" = config ]; then
    case \${COMP_WORDS[2]} in get|set|reset) words="${[...BY_KEY.keys()].join(" ")}" ;; esac
  fi
  COMPREPLY=($(compgen -W "$words" -- "$cur"))
  [ \${#COMPREPLY[@]} = 0 ] && COMPREPLY=($(compgen -f -- "$cur"))
}
complete -F _maeve maeve
`;

const zsh = () => `_maeve() {
  if (( CURRENT == 2 )); then compadd -- ${COMMANDS.join(" ")}
  elif (( CURRENT == 3 )); then
    case $words[2] in
${Object.entries(SUB).map(([c, w]) => `      ${c}) compadd -- ${w.join(" ")} ;;`).join("\n")}
      *) _files ;;
    esac
  elif (( CURRENT == 4 )) && [[ $words[2] = config ]]; then compadd -- ${[...BY_KEY.keys()].join(" ")}
  else _files
  fi
}
(( $+functions[compdef] )) && compdef _maeve maeve
`;

const fish = () => `complete -c maeve -n __fish_use_subcommand -f -a "${COMMANDS.join(" ")}"
${Object.entries(SUB).map(([c, w]) => `complete -c maeve -n "__fish_seen_subcommand_from ${c}; and test (count (commandline -opc)) = 2" -f -a "${w.join(" ")}"`).join("\n")}
complete -c maeve -n "__fish_seen_subcommand_from config; and test (count (commandline -opc)) = 3" -f -a "${[...BY_KEY.keys()].join(" ")}"
`;

const SHELLS = { bash, zsh, fish };
module.exports = { COMMANDS, script: (shell) => (Object.hasOwn(SHELLS, shell) ? SHELLS[shell]() : null) };
