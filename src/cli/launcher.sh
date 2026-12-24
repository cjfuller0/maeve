#!/bin/sh
# The `maeve` command of a Maeve that a package manager installed: a link to this file, which
# finds the app it is in. (install.sh writes one of its own, which can also update.)
me=$0
while [ -L "$me" ]; do
  to=$(readlink "$me")
  case "$to" in /*) me=$to ;; *) me=$(dirname "$me")/$to ;; esac
done
cli=$(cd "$(dirname "$me")" && pwd)/maeve.js
root=${cli%/[Rr]esources/app.asar.unpacked/src/cli/maeve.js}
if [ "$(uname -s)" = Darwin ]; then bin=$root/MacOS/Maeve; else bin=$root/maeve; fi

start() {
  if [ "$(uname -s)" = Darwin ]; then open -a "${root%/Contents}" ${1:+--args "--cwd=$1"}
  else
    flag=
    [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && flag=--no-sandbox
    (cd "$HOME" && nohup "$bin" $flag ${1:+"--cwd=$1"} >/dev/null 2>&1 &)
  fi
}
cli() { ELECTRON_RUN_AS_NODE=1 "$bin" "$cli" "$@"; }

case "${1:-}" in
  "") start; exit ;;
  update | uninstall) echo "maeve: your package manager installed Maeve, and does this too" >&2; exit 2 ;;
esac
# maeve DIR: a workspace there, starting Maeve first if it isn't running
case "$1" in
  */* | . | ..)
    if [ -d "$1" ]; then
      dir=$(cd "$1" && pwd)
      cli new --cwd "$dir" >/dev/null 2>&1 || start "$dir"
      exit
    fi ;;
esac
cli "$@"
