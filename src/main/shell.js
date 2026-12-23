// How a pane starts the user's shell so that Maeve's bin dir (the `claude` wrapper and
// the `maeve` CLI) comes first on PATH *after* the user's startup files have run.
// Prepending to PATH in the environment is not enough: macOS login shells run
// path_helper, and rc files often rebuild PATH. Like VS Code's shell integration:
// zsh gets a ZDOTDIR whose files source the user's own and then fix PATH; bash gets an
// --rcfile; fish an --init-command. Other shells just get the environment PATH.
const fs = require("fs");
const path = require("path");
const { script } = require("../cli/completion");

const ZSH = {
  ".zshenv": `# Maeve: run the user's .zshenv, then carry on with Maeve's dotfiles
MAEVE_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="\${MAEVE_USER_ZDOTDIR:-$HOME}"
[ -f "$ZDOTDIR/.zshenv" ] && . "$ZDOTDIR/.zshenv"
MAEVE_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$MAEVE_ZDOTDIR"
`,
  ".zprofile": `ZDOTDIR="$MAEVE_USER_ZDOTDIR"
[ -f "$ZDOTDIR/.zprofile" ] && . "$ZDOTDIR/.zprofile"
ZDOTDIR="$MAEVE_ZDOTDIR"
`,
  ".zshrc": `ZDOTDIR="$MAEVE_USER_ZDOTDIR"
[ -f "$ZDOTDIR/.zshrc" ] && . "$ZDOTDIR/.zshrc"
# Maeve's bin dir first, after everything the user's files did to PATH
[ -n "$MAEVE_BIN" ] && path=("$MAEVE_BIN" \${path:#$MAEVE_BIN})
export PATH
unset MAEVE_ZDOTDIR
[ -r "$MAEVE_COMPLETION/zsh" ] && . "$MAEVE_COMPLETION/zsh"
[ -r "$MAEVE_COMPLETION/marks.zsh" ] && . "$MAEVE_COMPLETION/marks.zsh"
# From here zsh reads the user's .zlogin itself, from the user's ZDOTDIR.
`,
};

const BASHRC = `# Maeve: run the user's startup files, then put Maeve's bin dir first on PATH
if [ "$MAEVE_LOGIN" = 1 ]; then
  [ -f /etc/profile ] && . /etc/profile
  for f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
    [ -f "$f" ] && { . "$f"; break; }
  done
else
  [ -f /etc/bash.bashrc ] && . /etc/bash.bashrc
  [ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"
fi
if [ -n "$MAEVE_BIN" ]; then
  PATH="$MAEVE_BIN:$(printf %s "$PATH" | tr ':' '\\n' | grep -vxF "$MAEVE_BIN" | paste -sd: -)"
  export PATH
fi
unset MAEVE_LOGIN
[ -r "$MAEVE_COMPLETION/bash" ] && . "$MAEVE_COMPLETION/bash"
[ -r "$MAEVE_COMPLETION/marks.bash" ] && . "$MAEVE_COMPLETION/marks.bash"
`;

// Tell Maeve where each prompt, command and output begins (OSC 133). The user's own prompt
// is wrapped each time it is drawn, since many are made anew by then.
const MARKS = {
  bash: `# Maeve: marks for prompts and commands
if [ -z "$__maeve_marks" ]; then
  __maeve_marks=1
  __maeve_status() { local s=$?; printf '\\e]133;D;%s\\a' "$s"; return "$s"; }
  __maeve_prompt() {
    local s=$?
    __maeve_ready=1
    case "$PS1" in *'133;A'*) ;; *) PS1='\\[\\e]133;A\\a\\]'"$PS1"'\\[\\e]133;B\\a\\]' ;; esac
    return "$s"
  }
  case "$(declare -p PROMPT_COMMAND 2>/dev/null)" in
    'declare -a'*) PROMPT_COMMAND=(__maeve_status "\${PROMPT_COMMAND[@]}" __maeve_prompt) ;;
    *) PROMPT_COMMAND="__maeve_status
$PROMPT_COMMAND
__maeve_prompt" ;;
  esac
  if [ $((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1])) -ge 404 ]; then
    PS0='\\e]133;C\\a'"$PS0"
  elif [ -z "$(trap -p DEBUG)" ]; then
    # no PS0 yet (macOS has bash 3.2): before the first command after a prompt instead
    __maeve_before() {
      [ -n "$__maeve_ready" ] && [ -z "$COMP_LINE" ] || return 0
      __maeve_ready=
      [ "$1" = __maeve_status ] || printf '\\e]133;C\\a'
    }
    trap '__maeve_before "$BASH_COMMAND"' DEBUG
  fi
fi
`,
  zsh: `# Maeve: marks for prompts and commands
if [[ -z "$__maeve_marks" ]]; then
  __maeve_marks=1
  __maeve_precmd() { print -n "\\e]133;D;$?\\a" }
  __maeve_prompt() {
    [[ "$PS1" == *'133;A'* ]] || PS1=$'%{\\e]133;A\\a%}'"$PS1"$'%{\\e]133;B\\a%}'
  }
  __maeve_preexec() { print -n "\\e]133;C\\a" }
  precmd_functions=(__maeve_precmd $precmd_functions __maeve_prompt)
  preexec_functions+=(__maeve_preexec)
fi
`,
  // fish 4 says all this itself
  fish: `if not string match -qr '^([4-9]|\\d\\d)' -- $version
  function __maeve_prompt --on-event fish_prompt; printf '\\e]133;A\\a'; end
  function __maeve_preexec --on-event fish_preexec; printf '\\e]133;C\\a'; end
  function __maeve_postexec --on-event fish_postexec; printf '\\e]133;D;%s\\a' $status; end
end
`,
};

/** Writes the integration files into dir; returns dir. */
function install(dir) {
  const zdir = path.join(dir, "zsh");
  fs.mkdirSync(zdir, { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(ZSH)) fs.writeFileSync(path.join(zdir, name), text);
  fs.writeFileSync(path.join(dir, "bashrc"), BASHRC);
  const to = path.join(dir, "completion");
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const s of ["bash", "zsh", "fish"]) fs.writeFileSync(path.join(to, s), script(s));
  for (const [s, text] of Object.entries(MARKS)) fs.writeFileSync(path.join(to, `marks.${s}`), text);
  return dir;
}

/**
 * {file, args, env} to spawn the shell. login: start a login shell (macOS convention,
 * since apps launched from Finder/Dock get almost no environment of their own).
 */
function spawnSpec(shell, { integrationDir, binDir, login, env }) {
  const name = path.basename(shell);
  const e = { ...env, MAEVE_BIN: binDir, MAEVE_COMPLETION: path.join(integrationDir, "completion") };
  e.PATH = [binDir, ...(env.PATH || "/usr/bin:/bin").split(":").filter((p) => p && p !== binDir)].join(":");
  if (name === "zsh") {
    if (env.ZDOTDIR) e.MAEVE_USER_ZDOTDIR = env.ZDOTDIR;
    e.ZDOTDIR = path.join(integrationDir, "zsh");
    return { file: shell, args: login ? ["-l"] : [], env: e };
  }
  if (name === "bash") {
    if (login) e.MAEVE_LOGIN = "1";
    return { file: shell, args: ["--rcfile", path.join(integrationDir, "bashrc"), "-i"], env: e };
  }
  if (name === "fish") {
    const init = `set -gx PATH "$MAEVE_BIN" (string match -v -- "$MAEVE_BIN" $PATH); test -r "$MAEVE_COMPLETION/fish"; and source "$MAEVE_COMPLETION/fish"; test -r "$MAEVE_COMPLETION/marks.fish"; and source "$MAEVE_COMPLETION/marks.fish"`;
    return { file: shell, args: [...(login ? ["-l"] : []), "--init-command", init], env: e };
  }
  return { file: shell, args: login ? ["-l"] : [], env: e };
}

module.exports = { install, spawnSpec };
