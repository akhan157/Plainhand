#!/bin/sh
# Harness-style installer:
#   curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh
#
# Downloads the app (and Node.js 22 when the computer has no Node 22 or newer),
# installs its dependencies and Chromium, creates a
# `plainhand` launcher, makes it work in new Terminal windows, adds a shortcut, and
# starts it. Your workspace is kept separately.
set -eu

REPO="akhan157/Plainhand"
HOME_DIR="${PLAINHAND_HOME:-$HOME/.plainhand}"
BIN_DIR="${PLAINHAND_BIN_DIR:-$HOME/.local/bin}"
APP="$HOME_DIR/app"
# latest (default) = newest GitHub release; main = development version; a tag such as
# v1.1.2; or, for testing, a full commit or refs/heads/<branch>.
VERSION="${PLAINHAND_VERSION:-latest}"
WORKSPACE="$HOME_DIR/workspace"
START=1
VERBOSE=0
SHORTCUT=1
EDIT_PROFILE=1
[ "${PLAINHAND_NO_PATH:-}" = 1 ] && EDIT_PROFILE=0
[ "${PLAINHAND_NO_SHORTCUT:-}" = 1 ] && SHORTCUT=0

# ── PATH and shortcuts ───────────────────────────────────────────────────────
# Defined first so a test can load just these (PLAINHAND_INSTALL_LIB=1 . ./install.sh).

# The startup file a new Terminal window reads for this person's shell.
profile_file() {
  shell_name=$(basename "${SHELL:-/bin/sh}")
  case "$shell_name" in
    zsh) echo "${ZDOTDIR:-$HOME}/.zshrc" ;;
    fish) echo "$HOME/.config/fish/config.fish" ;;
    bash)
      if [ "$(uname -s)" = Darwin ]; then
        # Terminal on a Mac starts login shells: the first of these files that exists wins.
        for f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
          if [ -f "$f" ]; then echo "$f"; return 0; fi
        done
        echo "$HOME/.bash_profile"
      else
        echo "$HOME/.bashrc"
      fi ;;
    *) echo "$HOME/.profile" ;;
  esac
}

# Make `plainhand` work in new Terminal windows. Appends one marked line to the shell's
# startup file, once, and never changes anything else in it. Returns 0 when the folder is
# (or already was) on the search path for new windows.
add_to_path() {
  case ":$PATH:" in *":$BIN_DIR:"*) return 0 ;; esac
  [ "$EDIT_PROFILE" = 1 ] || return 1
  file=$(profile_file)
  marker="# Added by the Plainhand installer so that typing plainhand works."
  case "$BIN_DIR" in "$HOME"/*) shown="\$HOME/${BIN_DIR#"$HOME"/}" ;; *) shown="$BIN_DIR" ;; esac
  if [ -f "$file" ] && grep -qF "$marker" "$file" 2>/dev/null; then return 0; fi
  mkdir -p "$(dirname "$file")" 2>/dev/null || return 1
  if [ "$(basename "${SHELL:-/bin/sh}")" = fish ]; then
    line="contains \"$shown\" \$PATH; or set -gx PATH \"$shown\" \$PATH"
  else
    line="export PATH=\"$shown:\$PATH\""
  fi
  { printf '\n%s\n%s\n' "$marker" "$line" >> "$file"; } 2>/dev/null || return 1
  return 0
}

# Does a new Terminal window find `plainhand`? Asks the person's own shell, with a time
# limit, so a slow or odd startup file cannot hang the installer.
plainhand_on_path_in_new_shell() {
  shell_path="${SHELL:-/bin/sh}"
  [ -x "$shell_path" ] || return 1
  out=$(mktemp)
  # Terminal on a Mac opens a login shell; a Linux terminal window opens a plain interactive one.
  flags=-ic
  [ "$(uname -s)" = Darwin ] && flags=-ilc
  ( "$shell_path" "$flags" 'command -v plainhand' </dev/null >"$out" 2>/dev/null ) &
  pid=$!
  waited=0
  while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt 15 ]; do sleep 1; waited=$((waited + 1)); done
  kill "$pid" 2>/dev/null || true
  found=1
  grep -q "plainhand" "$out" 2>/dev/null && found=0
  rm -f "$out"
  return "$found"
}

# A clickable way to open Plainhand again. Returns the name of what was made.
make_shortcut() {
  [ "$SHORTCUT" = 1 ] || return 1
  case "$(uname -s)" in
    Darwin)
      # An app in ~/Applications: Spotlight (Command+Space, type Plainhand) finds it.
      bundle="$HOME/Applications/Plainhand.app"
      rm -rf "$bundle"
      mkdir -p "$bundle/Contents/MacOS" || return 1
      cat > "$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Plainhand</string>
<key>CFBundleDisplayName</key><string>Plainhand</string>
<key>CFBundleIdentifier</key><string>io.plainhand.launcher</string>
<key>CFBundleExecutable</key><string>Plainhand</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
      printf '#!/bin/sh\nexec "%s/plainhand"\n' "$BIN_DIR" > "$bundle/Contents/MacOS/Plainhand"
      chmod +x "$bundle/Contents/MacOS/Plainhand"
      echo mac ;;
    Linux)
      dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
      mkdir -p "$dir" || return 1
      cat > "$dir/plainhand.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Plainhand
Comment=Your job applications, in your own words
Exec="$BIN_DIR/plainhand"
Icon=$APP/plainhand/web/favicon.svg
Terminal=false
Categories=Office;
DESKTOP
      chmod +x "$dir/plainhand.desktop" 2>/dev/null || true
      echo linux ;;
    *) return 1 ;;
  esac
}

# AI programs Plainhand downloaded used to sit inside the app folder, which is replaced
# whole on every update. They now live in the workspace; move an old one across first.
keep_connectors() {
  if [ -d "$APP/data/plainhand/connectors" ] && [ ! -d "$WORKSPACE/data/plainhand/connectors" ]; then
    mkdir -p "$WORKSPACE/data/plainhand"
    mv "$APP/data/plainhand/connectors" "$WORKSPACE/data/plainhand/connectors" 2>/dev/null || true
  fi
}

# A whole Plainhand app folder: its version, its server and its installed components.
app_ok() {
  [ -f "$1/VERSION" ] && [ -f "$1/plainhand-server.mjs" ] && [ -d "$1/node_modules" ]
}

# Replace $APP with the staged $APP.new so that a failure at any point leaves a working
# app: the current app is moved aside to $APP.prev, the new one is moved in and checked,
# and on any failure the previous app is moved back. $APP.prev is deleted only after the
# new app is in place and whole.
swap_app() {
  # A swap interrupted earlier (power loss, killed terminal) left only $APP.prev.
  if [ ! -d "$APP" ] && [ -d "$APP.prev" ]; then mv "$APP.prev" "$APP" || true; fi
  if ! app_ok "$APP.new"; then
    echo "The downloaded Plainhand is incomplete, so it was not installed. Your current Plainhand was not changed." >&2
    rm -rf "$APP.new"
    return 1
  fi
  rm -rf "$APP.prev" "$APP.old"
  if [ -d "$APP" ]; then
    if ! mv "$APP" "$APP.prev"; then
      echo "Plainhand could not move the current app folder aside. Your current Plainhand was not changed." >&2
      rm -rf "$APP.new"
      return 1
    fi
  fi
  if mv "$APP.new" "$APP" && app_ok "$APP"; then
    rm -rf "$APP.prev"
    return 0
  fi
  echo "Plainhand could not put the new version in place. Restoring the previous version." >&2
  if [ -d "$APP.prev" ]; then
    if [ -e "$APP" ]; then rm -rf "$APP.failed"; mv "$APP" "$APP.failed" 2>/dev/null || rm -rf "$APP"; fi
    mv "$APP.prev" "$APP" || echo "The previous version is kept in $APP.prev. Rename it to $APP to use it again." >&2
    rm -rf "$APP.failed"
  fi
  rm -rf "$APP.new"
  return 1
}

# Run one step quietly. Its output is kept in a log and shown only when the step fails.
step() {
  label="$1"; shift
  # Nothing a step runs may read the rest of this script from the pipe it arrives on.
  if [ "$VERBOSE" = 1 ]; then "$@" </dev/null; return $?; fi
  if "$@" >>"$LOG" 2>&1 </dev/null; then return 0; fi
  echo >&2
  echo "$label did not finish. The last lines it printed:" >&2
  tail -n 15 "$LOG" >&2
  return 1
}

# The one sentence that ends the install.
next_time_sentence() {
  # $1 = how to type it (plainhand, or the full path), $2 = shortcut kind or empty
  case "$2" in
    mac) echo "Next time, open Plainhand by pressing Command+Space, typing Plainhand and pressing Return, or by opening Terminal and typing $1." ;;
    linux) echo "Next time, open Plainhand from your app menu (search for Plainhand), or by opening a terminal and typing $1." ;;
    *) echo "Next time, open Plainhand by opening Terminal and typing $1." ;;
  esac
}

if [ -n "${PLAINHAND_INSTALL_LIB:-}" ]; then return 0 2>/dev/null || exit 0; fi

for arg in "$@"; do
  case "$arg" in
    --no-start) START=0 ;;
    --verbose) VERBOSE=1 ;;
    --no-shortcut) SHORTCUT=0 ;;
    --no-path) EDIT_PROFILE=0 ;;
    --help|-h)
      echo "Usage: curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh"
      echo "       PLAINHAND_HOME=/path PLAINHAND_BIN_DIR=/path PLAINHAND_VERSION=latest|main|vX.Y.Z|<commit>|refs/heads/<branch> sh install.sh [--no-start] [--verbose] [--no-shortcut] [--no-path]"
      echo "Workspace defaults to ~/.plainhand/workspace; launcher to ~/.local/bin/plainhand."
      echo "--verbose shows every step's own output. --no-path leaves your shell's startup file alone."
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

TMP=$(mktemp -d)
LOG="$TMP/install.log"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

need() { command -v "$1" >/dev/null 2>&1 || { echo "Plainhand needs $1. Install it and run this again." >&2; exit 1; }; }
need curl
need tar

# Node.js: use the computer's own Node 22+ when it has one. Otherwise download the
# official build into ~/.plainhand/node (no admin rights, nothing else on the
# computer changes). The checksums are pinned here, not fetched beside the file.
NODE_VERSION=22.23.5
NODE_DIR="$HOME_DIR/node"
node_ok() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
  [ "$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)" -ge 22 ]
}
if [ -x "$NODE_DIR/bin/node" ]; then PATH="$NODE_DIR/bin:$PATH"; export PATH; fi
if ! node_ok; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) NODE_PLATFORM=darwin-arm64; NODE_SHA=e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d ;;
    Darwin-x86_64) NODE_PLATFORM=darwin-x64; NODE_SHA=c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422 ;;
    Linux-x86_64) NODE_PLATFORM=linux-x64; NODE_SHA=c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1 ;;
    Linux-aarch64|Linux-arm64) NODE_PLATFORM=linux-arm64; NODE_SHA=8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3 ;;
    *) echo "Plainhand needs Node.js 22 or newer. Install it from https://nodejs.org and run this again." >&2; exit 1 ;;
  esac
  if [ -f /etc/alpine-release ]; then echo "Plainhand needs Node.js 22 or newer. Install it with your package manager and run this again." >&2; exit 1; fi
  echo "Downloading what Plainhand runs on (one time, about 50 MB)…"
  NODE_TMP=$(mktemp -d)
  NODE_FILE="node-v$NODE_VERSION-$NODE_PLATFORM.tar.gz"
  if ! curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$NODE_FILE" -o "$NODE_TMP/$NODE_FILE"; then
    rm -rf "$NODE_TMP"; echo "Could not download Node.js. Check your connection and run this again." >&2; exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then GOT=$(sha256sum "$NODE_TMP/$NODE_FILE" | cut -d' ' -f1)
  else GOT=$(shasum -a 256 "$NODE_TMP/$NODE_FILE" | cut -d' ' -f1); fi
  if [ "$GOT" != "$NODE_SHA" ]; then rm -rf "$NODE_TMP"; echo "The Node.js download did not match its checksum. Nothing was installed." >&2; exit 1; fi
  tar -xzf "$NODE_TMP/$NODE_FILE" -C "$NODE_TMP"
  mkdir -p "$HOME_DIR"
  rm -rf "$NODE_DIR"
  mv "$NODE_TMP/node-v$NODE_VERSION-$NODE_PLATFORM" "$NODE_DIR"
  rm -rf "$NODE_TMP"
  PATH="$NODE_DIR/bin:$PATH"; export PATH
  node_ok || { echo "Node.js was downloaded but does not start on this computer. Install it from https://nodejs.org and run this again." >&2; exit 1; }
fi
# When the computer's own Node is used, the launcher needs to find it even from an icon
# (a Finder or app-menu launch has a shorter search path than a Terminal window).
SYSTEM_NODE_DIR=""
if [ ! -x "$NODE_DIR/bin/node" ]; then SYSTEM_NODE_DIR=$(dirname "$(command -v node)"); fi

case "$VERSION" in
  main) REF="refs/heads/main"; LABEL="development version (main)" ;;
  latest)
    TAG=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" | sed -n 's#.*/releases/tag/##p')
    case "$TAG" in v[0-9]*) ;; *) echo "Could not find the latest Plainhand release. Check your connection, or set PLAINHAND_VERSION=main." >&2; exit 1 ;; esac
    REF="refs/tags/$TAG"; LABEL="$TAG" ;;
  v[0-9]*) REF="refs/tags/$VERSION"; LABEL="$VERSION" ;;
  *)
    # A full commit or a branch, so a pull request can install and test its own code.
    if printf '%s' "$VERSION" | grep -Eq '^[0-9a-f]{40}$'; then REF="$VERSION"; LABEL="commit $(printf '%.7s' "$VERSION")"
    elif printf '%s' "$VERSION" | grep -Eq '^refs/heads/[A-Za-z0-9._/-]+$'; then REF="$VERSION"; LABEL="branch ${VERSION#refs/heads/}"
    else echo "PLAINHAND_VERSION must be latest, main, a release tag such as v1.1.2, a full commit, or refs/heads/<branch>." >&2; exit 2; fi ;;
esac
echo "Downloading Plainhand ${LABEL}…"
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$TMP/plainhand.tar.gz"
tar -xzf "$TMP/plainhand.tar.gz" -C "$TMP"
SRC=""
for candidate in "$TMP"/Plainhand-*; do
  if [ -d "$candidate" ]; then SRC="$candidate"; break; fi
done
if [ -z "$SRC" ]; then echo "The download did not contain Plainhand." >&2; exit 1; fi

mkdir -p "$HOME_DIR"
rm -rf "$APP.new"
cp -R "$SRC" "$APP.new"

echo "Setting Plainhand up. This takes a minute or two…"
step "Setting Plainhand up" sh -c 'cd "$1" && npm ci --no-audit --no-fund --omit=dev --no-update-notifier --loglevel=error --no-progress' sh "$APP.new"

echo "Getting the browser Plainhand uses for PDFs (one time)…"
if ! step "Getting the browser" sh -c 'cd "$1" && node node_modules/playwright/cli.js install chromium' sh "$APP.new"; then
  echo "That did not finish. Plainhand still works; PDFs and form filling need it. You can try again later." >&2
fi

keep_connectors

swap_app || exit 1
mkdir -p "$WORKSPACE" "$BIN_DIR"

cat > "$BIN_DIR/plainhand" <<LAUNCHER
#!/bin/sh
# Plainhand's own Node.js, when the installer downloaded one, comes first.
if [ -x "$NODE_DIR/bin/node" ]; then PATH="$NODE_DIR/bin:\$PATH"; export PATH
elif [ -n "$SYSTEM_NODE_DIR" ]; then PATH="$SYSTEM_NODE_DIR:\$PATH"; export PATH; fi
# Runs in the background, so closing the Terminal window does not stop Plainhand.
# plainhand --foreground keeps it in this window instead; plainhand stop stops it.
PLAINHAND_DEFAULT_BACKGROUND=1; export PLAINHAND_DEFAULT_BACKGROUND
exec node "$APP/bin/plainhand.mjs" --data-root "$WORKSPACE" "\$@"
LAUNCHER
chmod +x "$BIN_DIR/plainhand"

# New Terminal windows should find `plainhand`; then check they really do.
TYPED="$BIN_DIR/plainhand"
if add_to_path; then
  case ":$PATH:" in
    *":$BIN_DIR:"*) TYPED="plainhand" ;;
    *) if plainhand_on_path_in_new_shell; then TYPED="plainhand"; fi ;;
  esac
fi
KIND=""
KIND=$(make_shortcut 2>/dev/null) || KIND=""

echo
echo "Plainhand is installed."
if [ "$VERBOSE" = 1 ]; then
  echo "  Your files: $WORKSPACE"
  echo "  Launcher:   $BIN_DIR/plainhand"
fi
next_time_sentence "$TYPED" "$KIND"
if [ "$START" -eq 0 ]; then
  exit 0
fi
echo
exec "$BIN_DIR/plainhand"
