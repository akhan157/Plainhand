#!/usr/bin/env bash
# Limit Playwright's apt refresh to signed Ubuntu sources on disposable runners.
# An unrelated vendor repository outage otherwise stops every browser suite.
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || {
  echo 'This installer requires a GitHub-hosted Linux runner.' >&2
  exit 1
}
sources=/etc/apt/sources.list.d/ubuntu.sources
if [[ ! -s "$sources" ]]; then sources=/etc/apt/sources.list; fi
test -s "$sources"
config=$(sudo mktemp /etc/apt/apt.conf.d/99plainhandXXXXXXXX)
trap 'sudo rm -f -- "$config"' EXIT
printf '%s\n' "Dir::Etc::sourcelist \"$sources\";" \
  'Dir::Etc::sourceparts "-";' | sudo tee "$config" >/dev/null
npx playwright install --with-deps "$@"
if [[ ${CHECK_XVFB:-} == 1 ]]; then
  if ! command -v xauth >/dev/null; then sudo apt-get install -y xauth; fi
  xvfb-run -a true
fi
