#!/bin/sh
# Runs the README's one-line installer on a machine where Node.js is hidden from PATH, so
# the installer has to download its own. Used by .github/workflows/clean-machine-journey.yml.
#
#   scripts/ci-clean-install.sh <full commit sha>   the installer and app of that commit
#   scripts/ci-clean-install.sh <vX.Y.Z>            the public download: the README line as
#                                                   written (main's installer), which must
#                                                   install that release
#
# PLAINHAND_HOME and PLAINHAND_BIN_DIR move the install, as they do for install.sh.
set -eu
REF="${1:?Pass a full commit or a release tag such as v1.4.2.}"
REPO=akhan157/Plainhand
HOME_DIR="${PLAINHAND_HOME:-$HOME/.plainhand}"
# Nor the launcher's folder: a person's new computer has no ~/.local/bin on PATH, so the
# installer must add it to the shell's startup file itself (the day-two check needs that).
BIN="${PLAINHAND_BIN_DIR:-$HOME/.local/bin}"
MASKED="node nodejs npm npx corepack"
MIRRORS="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/plainhand-ci-path-mirrors"
mkdir -p "$MIRRORS"
# A system folder (/usr/bin and the like) that holds Node.js also holds sh, tar and curl,
# which every clean computer has. Such a folder is replaced by a mirror of it without
# Node.js; any other folder with Node.js in it is left out.
mirror_of() {
  m="$MIRRORS/$(printf '%s' "$1" | tr -c 'A-Za-z0-9' '_')"
  rm -rf "$m"; mkdir -p "$m"
  for f in "$1"/* ; do
    name=$(basename "$f")
    case " $MASKED " in *" $name "*) continue ;; esac
    ln -s "$f" "$m/$name" 2>/dev/null || true
  done
  printf '%s\n' "$m"
}
# macOS /bin/sh can parse the case pattern's ')' as the end of $(...).
clean_dirs() {
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    if [ "$dir" = "$BIN" ] || [ "$dir" = "$BIN/" ]; then continue; fi
    if [ -x "$dir/node" ] || [ -x "$dir/nodejs" ]; then
      case "$dir" in /usr/bin|/bin|/usr/local/bin|/usr/sbin|/sbin) mirror_of "$dir" ;; esac
      continue
    fi
    printf '%s\n' "$dir"
  done
}
CLEAN=$(printf '%s\n' "$PATH" | tr ':' '\n' | clean_dirs | paste -sd: -)
if env PATH="$CLEAN" sh -c 'command -v node >/dev/null 2>&1'; then
  echo "Node.js is still on PATH; the machine is not clean." >&2
  exit 1
fi

# The README pipes curl into sh; a failed download would then "install" nothing and succeed.
# So the script is fetched first (failing loudly) and fed to sh on stdin, as the pipe does.
INSTALLER="$MIRRORS/install.sh"
run_installer() { # <script url> [PLAINHAND_VERSION]
  curl -fsSL "$1" -o "$INSTALLER"
  if [ -n "${2:-}" ]; then env PATH="$CLEAN" PLAINHAND_VERSION="$2" sh -s -- --no-start < "$INSTALLER"
  else env -u PLAINHAND_VERSION PATH="$CLEAN" sh -s -- --no-start < "$INSTALLER"; fi
}
if printf '%s' "$REF" | grep -Eq '^[0-9a-f]{40}$'; then
  # A candidate commit: the README line with this commit in place of main.
  SCRIPT="https://raw.githubusercontent.com/$REPO/$REF/install.sh"
  echo "Installing commit $REF with its own installer."
  run_installer "$SCRIPT" "$REF"
elif printf '%s' "$REF" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  # The public download. When the tag is the newest release, nothing is pinned: this is the
  # README line exactly as a person pastes it. An older tag is pinned, and the log says so.
  SCRIPT="https://raw.githubusercontent.com/$REPO/main/install.sh"
  LATEST=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" | sed -n 's#.*/releases/tag/##p')
  if [ "${JOURNEY_REQUIRE_LATEST:-}" = true ] || [ "$LATEST" = "$REF" ]; then
    echo "Installing the public release with the README line as written (expecting $REF)."
    run_installer "$SCRIPT"
  else
    echo "The newest release is ${LATEST:-unknown}, not $REF: installing $REF with PLAINHAND_VERSION=$REF."
    run_installer "$SCRIPT" "$REF"
  fi
else
  echo "Pass a full commit (40 hex characters) or a release tag such as v1.4.2, not '$REF'." >&2
  exit 2
fi
test -x "$HOME_DIR/node/bin/node"
# Where the installer put the line that lets a new Terminal find plainhand.
[ "${PLAINHAND_NO_PATH:-}" = 1 ] || grep -l "Added by the Plainhand installer" "$HOME/.zshrc" "$HOME/.bash_profile" "$HOME/.bashrc" "$HOME/.profile" 2>/dev/null | sed "s|^|PATH line written to: |" || echo "No PATH line written (plainhand was already reachable)."
echo "Installed Plainhand $(head -n 1 "$HOME_DIR/app/VERSION" | awk '{print $1}') with its own Node.js $("$HOME_DIR/node/bin/node" --version)"
