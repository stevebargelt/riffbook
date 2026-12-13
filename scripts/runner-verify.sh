#!/usr/bin/env bash
# Runs verify-riffbook in a GitHub Actions runner (Linux, as CI's verify-linux job runs it, or the
# macOS agent runner), printing each step to the job's log:
# readies the runner (scripts/runner-verify-setup.sh), launches the app from this checkout, runs
# the Doctor, then drives the Projects and Sessions journey
# (.claude/skills/verify-riffbook/features/projects-and-sessions.md: pick, New Session, the
# breadcrumb back) through the real window. Exits non-zero on the first step that fails, and stops
# the app either way. Run it from the checkout, after `pnpm install`:
#
#   scripts/runner-verify.sh
#
# The journeys that need Jobs (a Claude login) are not run: CI's verify-linux job has none. That
# includes this journey's `reopen`, which needs a turn sent first.
# Screenshots land in the run's evidence folder, which it prints; CI uploads it.
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
cd "$repo"

scripts/runner-verify-setup.sh
# Linux draws on the setup's Xvfb; macOS has a desktop session of its own.
if [[ "$(uname -s)" == Linux ]]; then export DISPLAY=:99; fi
R=.claude/skills/verify-riffbook/riff.mjs

step() { echo "== $*"; }
trap '"$R" stop >/dev/null 2>&1 || true' EXIT

step "launch"
"$R" launch

step "doctor"
"$R" doctor

step "pick: the picker lists Riffbook and opens its Project home"
"$R" shot 01-picker
"$R" text '#project-list' --text Riffbook
"$R" click '#project-list button' --text Riffbook
"$R" wait '#project-screen'
[[ "$("$R" text '#project-name')" == Riffbook ]] || { echo "FAIL #project-name is not Riffbook" >&2; exit 1; }
# `wait`, not `text`: `text` prints a hidden element's text too, and the list hides this one.
"$R" wait '#no-sessions' --timeout 3000
"$R" shot 02-project-home

step "new-session: New Session opens an empty Session window"
"$R" click '#new-session'
"$R" wait '#session-screen'
# So the run neither speaks nor streams audio (features/README.md).
# Each is a toggle, so check that the click left it on.
"$R" click '#voice-mute'
"$R" wait '#voice-mute[aria-pressed="true"]' --timeout 3000
"$R" click '#mic-mute'
"$R" wait '#mic-mute[aria-pressed="true"]' --timeout 3000
crumbs=$("$R" text '#crumbs' | tr '\n' ' ')
echo "$crumbs"
[[ "$crumbs" == "Projects › Riffbook › Session "* ]] || { echo "FAIL #crumbs reads: $crumbs" >&2; exit 1; }
"$R" shot 03-session

step "crumbs: the breadcrumb returns to the Project home and the picker"
"$R" click '#crumbs button' --text Riffbook
"$R" wait '#project-screen'
"$R" shot 04-project-home-again
"$R" click '#crumbs button' --text Projects
"$R" wait '#projects-screen'
"$R" shot 05-picker-again

echo "PASS verify-riffbook: Doctor and the Projects and Sessions journey, at $(git log -1 --format='%h %s')"
