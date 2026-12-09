#!/bin/sh
# Harness-style installer:
#   curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh
#
# Downloads the app (and Node.js 22 when the computer has no Node 22 or newer),
# installs its dependencies and Chromium, creates a
# `plainhand` launcher, and starts it. Your workspace is kept separately.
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

for arg in "$@"; do
  case "$arg" in
    --no-start) START=0 ;;
    --help|-h)
      echo "Usage: curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh"
      echo "       PLAINHAND_HOME=/path PLAINHAND_BIN_DIR=/path PLAINHAND_VERSION=latest|main|vX.Y.Z|<commit>|refs/heads/<branch> sh install.sh [--no-start]"
      echo "Workspace defaults to ~/.plainhand/workspace; launcher to ~/.local/bin/plainhand."
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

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
  echo "Downloading Node.js $NODE_VERSION for Plainhand (one time, about 50 MB)…"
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

TMP=$(mktemp -d)
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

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

echo "Installing dependencies…"
(cd "$APP.new" && npm ci --no-audit --no-fund --omit=dev)

echo "Installing Chromium (first run only)…"
if ! (cd "$APP.new" && node node_modules/playwright/cli.js install chromium); then
  echo "Chromium did not install. Plainhand can still run; PDFs and form assistance need it." >&2
  echo "If needed, run: npx playwright install chromium" >&2
fi

if [ -d "$APP" ]; then rm -rf "$APP.old"; mv "$APP" "$APP.old"; fi
mv "$APP.new" "$APP"
rm -rf "$APP.old"
mkdir -p "$WORKSPACE" "$BIN_DIR"

cat > "$BIN_DIR/plainhand" <<LAUNCHER
#!/bin/sh
# Plainhand's own Node.js, when the installer downloaded one, comes first.
if [ -x "$NODE_DIR/bin/node" ]; then PATH="$NODE_DIR/bin:\$PATH"; export PATH; fi
exec node "$APP/bin/plainhand.mjs" --data-root "$WORKSPACE" "\$@"
LAUNCHER
chmod +x "$BIN_DIR/plainhand"

echo
echo "Plainhand is installed."
echo "  Workspace: $WORKSPACE"
echo "  Launcher:  $BIN_DIR/plainhand"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Add $BIN_DIR to your PATH to run 'plainhand' from anywhere." ;;
esac
if [ "$START" -eq 0 ]; then
  echo "Run: $BIN_DIR/plainhand"
  exit 0
fi
exec "$BIN_DIR/plainhand"
