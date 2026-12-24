#!/bin/sh
# Install Maeve on macOS or Linux:
#
#   curl -fsSL https://raw.githubusercontent.com/cjfuller0/maeve/main/install.sh | sh
#
# Puts the app in /Applications (macOS) or ~/.local/share/maeve (Linux) and a `maeve`
# command in ~/.local/bin. Run it again to update. Settings:
#   MAEVE_VERSION=v0.3.0   a release tag instead of the latest
#   MAEVE_BIN_DIR=DIR      where the `maeve` command goes (default ~/.local/bin)
#   MAEVE_ARCHIVE=FILE     install from a local build instead of downloading
set -eu

REPO="${MAEVE_REPO:-cjfuller0/maeve}"
VERSION="${MAEVE_VERSION:-latest}"
BIN_DIR="${MAEVE_BIN_DIR:-$HOME/.local/bin}"
MARK="# maeve launcher, written by Maeve's install.sh"

say() { printf '%s\n' "$*"; }
die() { printf 'maeve install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=mac ;;
  Linux) os=linux ;;
  *) die "unsupported system $(uname -s): Maeve runs on macOS and Linux" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) die "unsupported CPU $(uname -m)" ;;
esac
if [ "$os" = linux ] && [ "$arch" != x64 ]; then die "Linux builds are x86_64 only for now"; fi
if [ "$os" = mac ]; then asset="Maeve-mac-$arch.zip"; else asset="Maeve-linux-$arch.tar.gz"; fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# ---- download
if [ -n "${MAEVE_ARCHIVE:-}" ]; then
  cp "$MAEVE_ARCHIVE" "$tmp/$asset"
else
  if [ "$VERSION" = latest ]; then url="https://github.com/$REPO/releases/latest/download/$asset"
  else url="https://github.com/$REPO/releases/download/$VERSION/$asset"; fi
  say "Downloading $asset…"
  if ! curl -fSL --progress-bar -o "$tmp/$asset" "$url"; then
    # a private repository: GitHub's CLI can still fetch it for someone logged in
    if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
      say "Trying with the GitHub CLI…"
      tag=""; [ "$VERSION" = latest ] || tag="$VERSION"
      gh release download $tag -R "$REPO" -p "$asset" -D "$tmp" --clobber || die "could not download $asset"
    else
      die "could not download $url (no release yet, or the repository is private: install the GitHub CLI and run gh auth login)"
    fi
  fi
fi

# ---- install the app
if [ "$os" = mac ]; then
  dest=/Applications
  [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
  ditto -x -k "$tmp/$asset" "$tmp/x"
  [ -d "$tmp/x/Maeve.app" ] || die "the download has no Maeve.app"
  rm -rf "$dest/Maeve.app"
  mv "$tmp/x/Maeve.app" "$dest/Maeve.app"
  # not notarized yet: clear the quarantine flag so Gatekeeper lets it open
  xattr -dr com.apple.quarantine "$dest/Maeve.app" 2>/dev/null || true
  app="$dest/Maeve.app"
  app_bin="$app/Contents/MacOS/Maeve"
  res="$app/Contents/Resources"
else
  data="${XDG_DATA_HOME:-$HOME/.local/share}"
  dest="$data/maeve"
  mkdir -p "$dest" "$tmp/x"
  tar -xzf "$tmp/$asset" -C "$tmp/x"
  top=$(find "$tmp/x" -mindepth 1 -maxdepth 1 -type d | head -n 1)
  [ -x "$top/maeve" ] || die "the download has no maeve binary"
  rm -rf "$dest/app.new"
  mv "$top" "$dest/app.new"
  rm -rf "$dest/app"
  mv "$dest/app.new" "$dest/app"
  app="$dest/app"
  app_bin="$app/maeve"
  res="$app/resources"
fi
cli="$res/app.asar.unpacked/src/cli/maeve.js"
[ -f "$cli" ] || die "the download has no maeve CLI ($cli)"

# Electron's sandbox needs unprivileged user namespaces; Ubuntu 24.04+ restricts them
sandbox_flag=""
if [ "$os" = linux ] && [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; then
  sandbox_flag="--no-sandbox"
fi

# ---- the `maeve` command
mkdir -p "$BIN_DIR"
launcher="$BIN_DIR/maeve"
if [ -e "$launcher" ] && ! grep -q "$MARK" "$launcher" 2>/dev/null; then
  mv "$launcher" "$BIN_DIR/maeve-previous"
  say "Moved your existing $launcher to $BIN_DIR/maeve-previous"
fi
cat > "$launcher" <<EOF
#!/bin/sh
$MARK
#   maeve            open Maeve (or bring it to the front)
#   maeve DIR        open a workspace in DIR (maeve . for here)
#   maeve update     install the latest version
#   maeve uninstall  remove Maeve (your sessions and settings stay)
#   maeve notify|new|split|set-status|...   talk to Maeve; see maeve help
OS=$os
APP='$app'
APP_BIN='$app_bin'
CLI='$cli'
REPO='$REPO'
SANDBOX='$sandbox_flag'
EOF
cat >> "$launcher" <<'EOF'
cli() { ELECTRON_RUN_AS_NODE=1 "$APP_BIN" "$CLI" "$@"; }
# start Maeve; with a directory, it opens a workspace there
start() {
  if [ "$OS" = mac ]; then open -a "$APP" ${1:+--args "--cwd=$1"}
  else (cd "$HOME" && nohup "$APP_BIN" $SANDBOX ${1:+"--cwd=$1"} >/dev/null 2>&1 &); fi
}
case "${1:-}" in
  notify|new|split|list|send|key|read|wait|tab|open|completion|resume|events|attach|workspace|note|ready|opinion|layout|zoom|swap|move|resize|toggle|worktree|ssh|askpass|browser|focus|close|rename|set-status|clear-status|set-progress|clear-progress|theme|themes|config|settings|claude-hook|claude-statusline|opencode-hook)
    cli "$@"; exit $? ;;
  help|-h|--help)
    [ -n "${2:-}" ] || { sed -n '3,7p' "$0" | sed 's/^#//'; echo; }
    cli help "${2:-}"; exit 0 ;;
  update)
    curl -fsSL "https://raw.githubusercontent.com/$REPO/main/install.sh" | sh; exit $? ;;
  uninstall)
    rm -rf "$APP"
    [ "$OS" = linux ] && rmdir "$(dirname "$APP")" 2>/dev/null
    [ "$OS" = linux ] && rm -f "${XDG_DATA_HOME:-$HOME/.local/share}/applications/maeve.desktop"
    rm -f "$0"
    echo "Maeve is uninstalled. Your settings are still in ~/.config/maeve; saved sessions are kept too."
    exit 0 ;;
  "")
    start; exit 0 ;;
esac
# maeve DIR: a workspace there, starting Maeve first if it isn't running
[ -d "$1" ] || { echo "maeve: no such directory: $1 (see maeve help)" >&2; exit 2; }
dir=$(cd "$1" && pwd)
cli new --cwd "$dir" >/dev/null 2>&1 && exit 0
start "$dir"
EOF
chmod 755 "$launcher"

# ---- Linux: an entry in the applications menu
if [ "$os" = linux ]; then
  apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  mkdir -p "$apps"
  icon="$res/app.asar.unpacked/icons/maeve.png"
  cat > "$apps/maeve.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Maeve
Comment=A terminal for running many coding agents side by side
Exec=$app_bin --ozone-platform=x11 $sandbox_flag
Icon=$icon
Terminal=false
Categories=Development;TerminalEmulator;
StartupWMClass=Maeve
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$apps" >/dev/null 2>&1 || true
fi

say ""
say "Maeve is installed."
case ":$PATH:" in
  *":$BIN_DIR:"*) say "Run: maeve" ;;
  *) say "Add $BIN_DIR to your PATH, then run: maeve"
     say "  e.g.  echo 'export PATH=\"$BIN_DIR:\$PATH\"' >> ~/.$(basename "${SHELL:-sh}")rc" ;;
esac
