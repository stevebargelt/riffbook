#!/usr/bin/env bash
# Readies a GitHub Actions runner (ubuntu-latest or macos-latest) for the verify-riffbook skill, so
# `riff.mjs launch` and `riff.mjs doctor` work there as on the owner's Mac, but for the Claude login
# the runner's shell is not given (Doctor reports it as `skip`). Run it once, from the checkout,
# after `pnpm install`:
#
#   scripts/runner-verify-setup.sh
#   export DISPLAY=:99   # Linux only; or prefix each riff.mjs command with DISPLAY=:99
#
# What a fresh runner lacks, and what this does about it:
# - Electron's binary: pnpm does not run Electron's install script (not in pnpm-workspace.yaml's
#   allowBuilds), so `node_modules/electron/dist` is missing. Runs that install script.
# - Linux only: Chromium's setuid sandbox helper. `chrome-sandbox` must be owned by root with mode
#   4755, or Electron aborts at start. Fixes it with passwordless sudo, which the runner has.
# - Linux only: a display. Starts Xvfb on :99 (1440x900), left running for the run's later
#   commands. A macOS runner has a logged-in desktop of its own.
# - The picker's apps: `~/code/home/AGENTS.md` with Riffbook under `## Apps`, pointing at this
#   checkout, when the file does not exist (a runner has no home repo). An existing file is left.
#
# It refuses to run outside GitHub Actions: on the owner's machine none of this is wanted.
set -euo pipefail

[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo "runner-verify-setup: only for a GitHub Actions runner" >&2; exit 1; }
os=$(uname -s)
[[ "$os" == Linux || "$os" == Darwin ]] || { echo "runner-verify-setup: only for a Linux or macOS runner" >&2; exit 1; }

repo=$(git rev-parse --show-toplevel)
cd "$repo"

# path.txt names the binary inside dist/ (electron, or Electron.app/Contents/MacOS/Electron); the
# install script writes it along with dist/.
pkg=$(node -p 'require("path").dirname(require.resolve("electron/package.json"))')
if [[ ! -f "$pkg/path.txt" || ! -x "$pkg/dist/$(cat "$pkg/path.txt")" ]]; then
  node "$pkg/install.js"
fi
electron="$pkg/dist/$(cat "$pkg/path.txt")"
[[ -x "$electron" ]] || { echo "FAIL no Electron binary at $electron" >&2; exit 1; }
echo "ok   Electron at $electron"

if [[ "$os" == Linux ]]; then
  sudo -n chown root:root "$pkg/dist/chrome-sandbox"
  sudo -n chmod 4755 "$pkg/dist/chrome-sandbox"
  echo "ok   its chrome-sandbox root-owned 4755"

  # An Xvfb on :99 is running and has made its socket. A socket a dead Xvfb left behind is not
  # one: it is removed and a new Xvfb started.
  x99=/tmp/.X11-unix/X99
  xvfb_running() { pgrep -f '(^|/)Xvfb :99( |$)' >/dev/null; }
  xvfb_up() { xvfb_running && [[ -S "$x99" ]]; }
  if ! xvfb_up; then
    if ! command -v Xvfb >/dev/null; then
      sudo -n apt-get update -qq
      sudo -n apt-get install -y -qq xvfb >/dev/null
    fi
    xvfb_running || sudo -n rm -f "$x99" /tmp/.X99-lock
    setsid Xvfb :99 -screen 0 1440x900x24 -nolisten tcp >/dev/null 2>&1 < /dev/null &
    for _ in $(seq 1 50); do
      xvfb_up && break
      sleep 0.1
    done
  fi
  xvfb_up || { echo "FAIL Xvfb did not start on :99" >&2; exit 1; }
  echo "ok   Xvfb on :99: export DISPLAY=:99 before riff.mjs"
fi

home_agents="$HOME/code/home/AGENTS.md"
if [[ ! -e "$home_agents" ]]; then
  mkdir -p "$(dirname "$home_agents")"
  printf '# Home (agent runner)\n\n## Apps\n\n- Riffbook (this checkout): `%s`\n' "$repo" >"$home_agents"
  echo "ok   wrote $home_agents listing Riffbook at $repo"
else
  echo "ok   $home_agents exists; left as it is"
fi
