#!/bin/sh
# Runs the README's one-line installer for one commit on a machine where Node.js is
# hidden from PATH, so the installer has to download its own. Used (twice) by
# .github/workflows/clean-machine-journey.yml.
#   scripts/ci-clean-install.sh <full commit sha>
set -eu
SHA="${1:?Pass the commit to install.}"
CLEAN=$(printf '%s' "$PATH" | tr ':' '\n' | while IFS= read -r dir; do
  if [ -n "$dir" ] && [ ! -x "$dir/node" ]; then printf '%s\n' "$dir"; fi
done | paste -sd: -)
if env PATH="$CLEAN" sh -c 'command -v node >/dev/null 2>&1'; then
  echo "Node.js is still on PATH; the machine is not clean." >&2
  exit 1
fi
# The README line, with this commit in place of main (the script and the app it installs).
env PATH="$CLEAN" PLAINHAND_VERSION="$SHA" sh -c "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/$SHA/install.sh | sh -s -- --no-start"
test -x "$HOME/.plainhand/node/bin/node"
echo "Installed with Plainhand's own Node.js: $("$HOME/.plainhand/node/bin/node" --version)"
