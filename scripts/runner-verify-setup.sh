#!/usr/bin/env bash
# Readies an agent runner (macOS, or Linux ubuntu-latest) for the verify-riffbook skill, so
# `riff.mjs launch` and `riff.mjs doctor` work there as on the owner's Mac. Run it once, from the
# checkout, after `pnpm install`:
#
#   scripts/runner-verify-setup.sh
#   export DISPLAY=:99   # Linux only, or prefix each riff.mjs command with DISPLAY=:99
#   $CLAUDE_LOGIN_COMMAND .claude/skills/verify-riffbook/riff.mjs launch   # Jobs get a Claude login
#
# What a fresh runner lacks, and what this does about it:
# - Electron's binary: pnpm does not run Electron's install script (not in pnpm-workspace.yaml's
#   allowBuilds), so `node_modules/electron/dist` is missing. Runs that install script.
# - Linux only: Chromium's setuid sandbox helper: `chrome-sandbox` must be owned by root with mode
#   4755, or Electron aborts at start. Fixes it with passwordless sudo, which the runner has.
# - Linux only: a display: starts Xvfb on :99 (1440x900), left running for the run's later
#   commands. A macOS runner has a logged-in desktop session of its own.
# - What a prototype's sandbox needs (@anthropic-ai/sandbox-runtime). On Linux: `bubblewrap`,
#   `socat` and `ripgrep`, installed with apt when missing, and user namespaces that keep their
#   capabilities, which Ubuntu 24.04's AppArmor takes away (see below). On macOS the sandbox is
#   the system's Seatbelt (`sandbox-exec`), so it only checks that `sandbox-exec` and `rg` are
#   there, installing ripgrep with Homebrew when it is not.
# - The picker's apps: `~/code/home/AGENTS.md` with Riffbook under `## Apps`, pointing at this
#   checkout, when the file does not exist (a runner has no home repo). An existing file is left.
# - A throwaway Project for to-prototype.sh: `~/code/riffbook-check`, a repo whose `origin` is a
#   bare repo beside it (`~/code/riffbook-check-origin.git`), so a prototype's pushes stay on the
#   runner and never reach GitHub. It gets a git author identity of its own, which a runner's git
#   lacks and a prototype's commits need. Added under `## Apps` (even in a file that existed) when
#   no line there names its folder.
#
# It refuses to run outside GitHub Actions: on the owner's machine none of this is wanted.
set -euo pipefail

[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo "runner-verify-setup: only for a GitHub Actions runner" >&2; exit 1; }
os=$(uname -s)
[[ "$os" == Linux || "$os" == Darwin ]] || { echo "runner-verify-setup: only for a Linux or macOS runner" >&2; exit 1; }

repo=$(git rev-parse --show-toplevel)
cd "$repo"

dist=$(node -p 'require("path").join(require("path").dirname(require.resolve("electron/package.json")), "dist")')
electron_installed() { [[ -f "$(dirname "$dist")/path.txt" && -x "$(node -p 'require("electron")' 2>/dev/null)" ]]; }
electron_installed || node "$(dirname "$dist")/install.js"
electron_installed || { echo "FAIL Electron's binary is missing after its install script" >&2; exit 1; }

if [[ "$os" == Darwin ]]; then
  echo "ok   Electron at $(node -p 'require("electron")')"
  command -v sandbox-exec >/dev/null || { echo "FAIL no sandbox-exec for the prototype's sandbox" >&2; exit 1; }
  # `|| true`: under `set -e` a failed brew would end the script here, silently, before the FAIL line.
  command -v rg >/dev/null || brew install --quiet ripgrep >/dev/null || true
  command -v rg >/dev/null || { echo "FAIL no rg, and brew install ripgrep did not give one" >&2; exit 1; }
  echo "ok   sandbox-exec and rg for the prototype's sandbox"
else
  sudo -n chown root:root "$dist/chrome-sandbox"
  sudo -n chmod 4755 "$dist/chrome-sandbox"
  echo "ok   Electron at $dist/electron, its chrome-sandbox root-owned 4755"

  missing=()
  command -v bwrap >/dev/null || missing+=(bubblewrap)
  command -v socat >/dev/null || missing+=(socat)
  command -v rg >/dev/null || missing+=(ripgrep)
  if ((${#missing[@]})); then
    sudo -n apt-get update -qq
    sudo -n apt-get install -y -qq "${missing[@]}" >/dev/null
  fi
  # Ubuntu 24.04 strips capabilities from unprivileged user namespaces, which bwrap and the
  # sandbox's seccomp helper both need ("apply-seccomp: write /proc/self/setgroups … Permission
  # denied"): the sysctl lifts that, and the bwrap profile that does the same is unloaded.
  sudo -n sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0
  if sudo -n test -e /sys/kernel/security/apparmor/profiles &&
    sudo -n grep -q '^unpriv_bwrap ' /sys/kernel/security/apparmor/profiles; then
    sudo -n apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict
  fi
  echo "ok   bwrap, socat and rg for the prototype's sandbox, with capable user namespaces"

  # An Xvfb on :99 is running and has made its socket. A socket a dead Xvfb left behind is not one:
  # it is removed and a new Xvfb started.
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
  echo "ok   $home_agents exists; its Riffbook line left to it"
fi

check="$HOME/code/riffbook-check"
check_origin="$HOME/code/riffbook-check-origin.git"
if [[ ! -d "$check/.git" ]]; then
  git init -q --bare --initial-branch=main "$check_origin"
  git init -q --initial-branch=main "$check"
  # A runner's git has no author identity, and a prototype's worktree commits (its worktrees
  # share this repo's config).
  git -C "$check" config user.name riffbook-verify
  git -C "$check" config user.email riffbook-verify@localhost
  printf '# riffbook-check\n\nA throwaway Project for verifying Riffbook in the agent runner.\n' >"$check/README.md"
  git -C "$check" add README.md
  git -C "$check" commit -q -m "chore: start riffbook-check"
  git -C "$check" remote add origin "$check_origin"
  git -C "$check" push -q -u origin main
fi
# Into the `## Apps` list, right under its heading: the picker reads only that section, so a line
# appended at the end of a file with a heading after the list would never show.
if ! grep -qF "\`$check\`" "$home_agents"; then
  grep -qE '^##[[:space:]]+Apps[[:space:]]*$' "$home_agents" ||
    { echo "FAIL $home_agents has no ## Apps list to add riffbook-check to" >&2; exit 1; }
  line=$(printf -- '- riffbook-check (throwaway, origin on this runner): `%s`' "$check")
  awk -v line="$line" '{ print } !done && /^##[[:space:]]+Apps[[:space:]]*$/ { print line; done = 1 }' \
    "$home_agents" >"$home_agents.tmp"
  mv "$home_agents.tmp" "$home_agents"
fi
echo "ok   riffbook-check at $check, its origin $check_origin, listed in $home_agents"
