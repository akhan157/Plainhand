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

# The app in $1 actually starts: its VERSION has a version in it, its launcher is there,
# and Node can load its server module together with every module that imports (its own
# files and node_modules), without starting it. The path goes in through the environment,
# never as argv[1], so the server's "run as main" check stays false: nothing listens on a
# port and no workspace is touched. Skipped (but app_ok still required) when node is not
# on the PATH. An import that hangs fails the check after 30 seconds (exit 124, or killed
# by run_bounded below when it blocks Node itself) instead of hanging the installer.
APP_IMPORT_CHECK="import { pathToFileURL } from 'node:url'; const t = setTimeout(() => process.exit(124), Number(process.env.PLAINHAND_CHECK_TIMEOUT_MS) > 0 ? Number(process.env.PLAINHAND_CHECK_TIMEOUT_MS) : 30000); const m = await import(pathToFileURL(process.env.PLAINHAND_CHECK_ENTRY).href); clearTimeout(t); if (typeof m.createPlainhand !== 'function') process.exit(1); process.exit(0);"
app_starts() {
  app_ok "$1" || return 1
  [ -n "$(head -n 1 "$1/VERSION" 2>/dev/null | tr -d '[:space:]')" ] || return 1
  [ -f "$1/bin/plainhand.mjs" ] || return 1
  command -v node >/dev/null 2>&1 || return 0
  node --check "$1/plainhand-server.mjs" >/dev/null 2>&1 || return 1
  node --check "$1/bin/plainhand.mjs" >/dev/null 2>&1 || return 1
  entry_dir=$(cd "$1" 2>/dev/null && pwd) || return 1
  run_bounded "${PLAINHAND_APP_START_TIMEOUT:-30}" app_import_check "$entry_dir" || return 1
  return 0
}
# Node's own timer above cannot fire if the import blocks its event loop (a synchronous
# endless loop), so this shell also bounds the check: past the limit (seconds, fractions
# allowed) the check is sent TERM, then KILL two seconds later, and fails.
app_import_check() {
  cd / && PLAINHAND_CHECK_ENTRY="$1/plainhand-server.mjs" exec node --input-type=module -e "$APP_IMPORT_CHECK"
}
run_bounded() {
  bound_limit="$1"; shift
  ( "$@" ) </dev/null >/dev/null 2>&1 &
  bound_pid=$!
  (
    sleep "$bound_limit" & bound_sleep=$!
    trap 'kill "$bound_sleep" 2>/dev/null; exit 0' TERM
    wait "$bound_sleep" || exit 0
    kill -TERM "$bound_pid" 2>/dev/null || exit 0
    sleep 2 & bound_sleep=$!
    wait "$bound_sleep"
    kill -KILL "$bound_pid" 2>/dev/null
    exit 0
  ) </dev/null >/dev/null 2>&1 &
  bound_watch=$!
  wait "$bound_pid"; bound_status=$?
  kill -TERM "$bound_watch" 2>/dev/null
  wait "$bound_watch" 2>/dev/null
  return "$bound_status"
}

# One install or update at a time per Plainhand home. The lock is a file that already
# holds its owner (pid=<pid>, token=<random>) before it appears: the owner line is written
# to a private claim file first, then hard-linked into place. ln fails when the lock
# exists, and the link is one atomic step, so the lock is never seen empty or half-written
# and nobody can take it over while its owner is still writing it.
#
# Clearing an abandoned lock is itself serialized by a second lock ($lock.recover), taken
# the same way. Only while holding it is the lock looked at again, and it is moved aside
# only if it is still the same file with the same dead owner that was judged abandoned. An
# installer that paused after judging the lock stale can therefore never remove a lock
# another installer has taken over meanwhile.
#
# Older installers used a folder ($lock/pid). Such a folder is still honoured: refused
# while its owner runs, cleared the same careful way when its owner is gone.
INSTALL_LOCK=""
INSTALL_LOCK_TOKEN=""
lock_owner() {
  if [ -d "$1" ] && [ ! -L "$1" ]; then cat "$1/pid" 2>/dev/null || echo ""
  else sed -n 's/^pid=//p' "$1" 2>/dev/null | head -n 1; fi
}
lock_token() { sed -n 's/^token=//p' "$1" 2>/dev/null | head -n 1; }
lock_inode() { ls -di "$1" 2>/dev/null | awk '{print $1}'; }
owner_alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }
new_lock_token() {
  t=$(od -An -N12 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n')
  [ -n "$t" ] || t="$$-$(date +%s 2>/dev/null)"
  printf '%s' "$t"
}
# Publishes a lock at $1 already holding this installer's pid and token $2. Returns 0 when
# taken, 1 when the lock exists, 2 when it cannot be made here at all.
# There is no fallback for a file system without hard links: a non-atomic create can be
# seen empty, and two installers could then both believe they hold the lock. ln failing
# while nothing is at $1 means hard links do not work here, and the install stops.
publish_lock() {
  target="$1"
  claim="$target.claim.$$"
  rm -f "$claim"
  ( umask 077 && printf 'pid=%s\ntoken=%s\n' "$$" "$2" > "$claim" ) 2>/dev/null || { rm -f "$claim"; return 1; }
  if ln "$claim" "$target" 2>/dev/null; then
    # ln into an existing folder (an older installer's lock) links inside it instead:
    # that is not the lock, so undo it and report the lock as taken.
    if [ "$(lock_inode "$target")" = "$(lock_inode "$claim")" ]; then rm -f "$claim"; return 0; fi
    rm -f "$target/$(basename "$claim")"
    rm -f "$claim"
    return 1
  fi
  rm -f "$claim"
  if [ -e "$target" ] || [ -L "$target" ]; then return 1; fi
  return 2
}
lock_unsupported() {
  echo "Plainhand could not create its install lock in $HOME_DIR: this disk does not support hard links, which the lock needs so two installs never run at once. Install Plainhand on a local disk (set PLAINHAND_HOME to a folder there) and try again." >&2
}
# Removes the lock at $1 if it is still the one with inode $2 and owner $3: renamed aside
# first (one atomic step), then checked and removed. A lock that turns out to be another
# one is linked back (never over a lock taken meanwhile).
clear_lock() {
  aside="$1.stale.$$"
  mv "$1" "$aside" 2>/dev/null || return 0
  if [ "$(lock_inode "$aside")" = "$2" ] && [ "$(lock_owner "$aside")" = "$3" ]; then rm -rf "$aside"; return 0; fi
  if [ -d "$aside" ] && [ ! -L "$aside" ]; then mv "$aside" "$1" 2>/dev/null || rm -rf "$aside"
  else ln "$aside" "$1" 2>/dev/null; rm -f "$aside"; fi
  return 0
}
# A no-op hook between judging the lock abandoned and clearing it (tests pause here).
install_lock_pause() { :; }
# Returns 0 when taken, 1 when someone else holds it, 2 when it cannot be made here.
take_recover_lock() {
  rec="$1"
  rrc=0
  publish_lock "$rec" "$INSTALL_LOCK_TOKEN" || rrc=$?
  case $rrc in 0) return 0 ;; 2) return 2 ;; esac
  # Someone else is clearing the lock. If they died doing it (owner gone for more than
  # five seconds), clear theirs the same careful way; the caller tries again.
  rowner=$(lock_owner "$rec")
  owner_alive "$rowner" && return 1
  rnode=$(lock_inode "$rec")
  [ -n "$rnode" ] || return 1
  sleep 5
  [ "$(lock_inode "$rec")" = "$rnode" ] || return 1
  [ "$(lock_owner "$rec")" = "$rowner" ] || return 1
  owner_alive "$rowner" && return 1
  clear_lock "$rec" "$rnode" "$rowner"
  return 1
}
release_recover_lock() {
  if [ "$(lock_owner "$1")" = "$$" ] && [ "$(lock_token "$1")" = "$INSTALL_LOCK_TOKEN" ]; then rm -f "$1"; fi
  return 0
}
acquire_install_lock() {
  lock="$HOME_DIR/.install.lock"
  mkdir -p "$HOME_DIR"
  INSTALL_LOCK_TOKEN=$(new_lock_token)
  tries=0
  while :; do
    prc=0
    publish_lock "$lock" "$INSTALL_LOCK_TOKEN" || prc=$?
    case $prc in
      0) break ;;
      2) lock_unsupported; return 1 ;;
    esac
    owner=$(lock_owner "$lock")
    if owner_alive "$owner"; then
      echo "Another Plainhand install or update is already running (process $owner). Wait for it to finish, then try again." >&2
      return 1
    fi
    tries=$((tries + 1))
    if [ "$tries" -gt 5 ]; then
      echo "Plainhand could not take the install lock ($lock). If no other install is running, delete it and try again." >&2
      return 1
    fi
    lock_node=$(lock_inode "$lock")
    [ -n "$lock_node" ] || continue # released meanwhile: try again
    # Only an older installer's folder (it wrote the pid after making the folder), or a
    # lock an older installer made without hard links, can be seen without an owner: wait
    # before calling it abandoned.
    if [ -z "$owner" ]; then
      sleep 2
      owner=$(lock_owner "$lock")
      owner_alive "$owner" && continue
    fi
    install_lock_pause
    trc=0
    take_recover_lock "$lock.recover" || trc=$?
    case $trc in
      0) ;;
      2) lock_unsupported; return 1 ;;
      *) sleep 1; continue ;;
    esac
    # Looked at again under $lock.recover: still the same lock, with the same owner,
    # and that owner still gone?
    if [ "$(lock_inode "$lock")" = "$lock_node" ] && [ "$(lock_owner "$lock")" = "$owner" ] && ! owner_alive "$owner"; then
      clear_lock "$lock" "$lock_node" "$owner"
    fi
    release_recover_lock "$lock.recover"
  done
  INSTALL_LOCK="$lock"
  return 0
}
release_install_lock() {
  if [ -n "$INSTALL_LOCK" ] && [ "$(lock_owner "$INSTALL_LOCK")" = "$$" ] && [ "$(lock_token "$INSTALL_LOCK")" = "$INSTALL_LOCK_TOKEN" ]; then rm -f "$INSTALL_LOCK"; fi
  INSTALL_LOCK=""
}

# A swap interrupted earlier (power loss, killed terminal) can leave the previous app in
# $APP.prev. Put it back before anything else. $APP.prev may be the only working copy, so
# it is deleted only once $APP itself is proven to start, and every move is checked: if
# one fails, nothing more is changed.
recover_prev() {
  [ -d "$APP.prev" ] || return 0
  if [ -d "$APP" ] && app_starts "$APP"; then
    # The swap finished; only its cleanup was cut off.
    rm -rf "$APP.prev"
    return 0
  fi
  if ! app_starts "$APP.prev"; then
    if [ -e "$APP" ]; then
      # Neither copy starts. Keep both where they are (the download about to be installed
      # replaces $APP through the normal swap) and say so.
      echo "Neither $APP nor the earlier copy $APP.prev starts. Both were left in place; installing the download over $APP." >&2
      rm -rf "$APP.old"
      if ! mv "$APP.prev" "$APP.old"; then
        echo "Plainhand could not move the earlier copy $APP.prev out of the way. Nothing was changed." >&2
        return 1
      fi
      return 0
    fi
    # No app at all and an earlier copy that does not start: move it out of the swap's
    # path (never delete it).
    rm -rf "$APP.old"
    if ! mv "$APP.prev" "$APP.old"; then
      echo "Plainhand could not move the incomplete earlier copy $APP.prev out of the way. Nothing was changed." >&2
      return 1
    fi
    return 0
  fi
  # $APP.prev starts and $APP does not (or is missing): move the broken one aside, then
  # put the working copy back.
  broken=""
  if [ -e "$APP" ]; then
    broken="$APP.broken.$$"
    rm -rf "$broken"
    if ! mv "$APP" "$broken"; then
      echo "Plainhand could not move the broken app folder $APP aside to restore $APP.prev. Nothing else was changed. Close Plainhand and try again." >&2
      return 1
    fi
  fi
  if ! mv "$APP.prev" "$APP"; then
    echo "Plainhand could not restore the previous app from $APP.prev. It was kept there: rename it to $APP to use it again, then run the installer again." >&2
    if [ -n "$broken" ] && [ ! -e "$APP" ]; then mv "$broken" "$APP" 2>/dev/null || true; fi
    return 1
  fi
  if [ -n "$broken" ]; then rm -rf "$broken"; fi
  return 0
}

# Replace $APP with the staged folder ($1, default $APP.new) so that a failure at any
# point leaves a working app: the current app is moved aside to $APP.prev, the new one is
# moved in and checked to start, and on any failure the previous app is moved back.
# $APP.prev is deleted only after the new app is in place and passes its checks.
swap_app() {
  NEW="${1:-$APP.new}"
  recover_prev || { rm -rf "$NEW"; return 1; }
  if ! app_starts "$NEW"; then
    echo "The downloaded Plainhand is incomplete, so it was not installed. Your current Plainhand was not changed." >&2
    rm -rf "$NEW"
    return 1
  fi
  if [ -d "$APP" ]; then
    if ! mv "$APP" "$APP.prev"; then
      echo "Plainhand could not move the current app folder aside (is Plainhand still running?). Your current Plainhand was not changed." >&2
      rm -rf "$NEW"
      return 1
    fi
  fi
  if mv "$NEW" "$APP" && app_starts "$APP"; then
    # Earlier copies are removed only now that a working app is in place.
    rm -rf "$APP.prev" "$APP.old"
    return 0
  fi
  echo "Plainhand could not put the new version in place. Restoring the previous version." >&2
  if [ -d "$APP.prev" ]; then
    if [ -e "$APP" ]; then
      rm -rf "$APP.failed"
      if ! mv "$APP" "$APP.failed" 2>/dev/null && ! rm -rf "$APP"; then
        echo "The previous version is kept in $APP.prev. Remove $APP, then rename $APP.prev to $APP to use it again." >&2
        rm -rf "$NEW"
        return 1
      fi
    fi
    if ! mv "$APP.prev" "$APP"; then
      echo "The previous version is kept in $APP.prev. Rename it to $APP to use it again." >&2
      rm -rf "$NEW"
      return 1
    fi
    rm -rf "$APP.failed"
  fi
  rm -rf "$NEW"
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
STAGE=""
cleanup() {
  rm -rf "$TMP"
  if [ -n "$STAGE" ]; then rm -rf "$STAGE"; fi
  release_install_lock
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
acquire_install_lock || exit 1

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
# A private staging folder for this run, beside the app (same disk, so the final move is
# a rename). A leftover from an older installer is removed under the lock.
rm -rf "$APP.new"
STAGE=$(mktemp -d "$HOME_DIR/.app-stage.XXXXXX")
NEW_APP="$STAGE/app"
cp -R "$SRC" "$NEW_APP"

echo "Setting Plainhand up. This takes a minute or two…"
step "Setting Plainhand up" sh -c 'cd "$1" && npm ci --no-audit --no-fund --omit=dev --no-update-notifier --loglevel=error --no-progress' sh "$NEW_APP"

echo "Getting the browser Plainhand uses for PDFs (one time)…"
if ! step "Getting the browser" sh -c 'cd "$1" && node node_modules/playwright/cli.js install chromium' sh "$NEW_APP"; then
  echo "That did not finish. Plainhand still works; PDFs and form filling need it. You can try again later." >&2
fi

keep_connectors

swap_app "$NEW_APP" || exit 1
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
# exec skips the EXIT trap: release the install lock and staging first.
cleanup
trap - EXIT
exec "$BIN_DIR/plainhand"
