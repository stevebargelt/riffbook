#!/usr/bin/env bash
# CI's `bars-hold-still` job (#132): readies the runner, launches the built app through
# verify-riffbook's riff.mjs, opens a new Session in Riffbook and runs
# scripts/verify-bars-hold-still.sh in it. It exits non-zero when any step fails, and stops the
# app on the way out. The window's screenshots and app.log stay in the run's evidence folder under
# ~/.cache/riffbook-verify/, which the job uploads.
#
#   pnpm install --frozen-lockfile
#   scripts/ci-verify-bars.sh
#
# Like runner-verify-setup.sh it runs only on a GitHub Actions runner, Linux or macOS.
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
cd "$repo"
R=.claude/skills/verify-riffbook/riff.mjs

scripts/runner-verify-setup.sh
if [[ "$(uname -s)" == Linux ]]; then export DISPLAY=:99; fi

echo "== launch"
trap '"$R" stop || true' EXIT
"$R" launch

echo "== a new Session in Riffbook"
"$R" click '#project-list button' --text Riffbook
"$R" wait '#project-screen'
"$R" click '#new-session'
"$R" wait '#session-screen'
crumbs=$("$R" text '#crumbs' | tr '\n' ' ')
echo "$crumbs"
[[ "$crumbs" == "Projects › Riffbook › Session "* ]] || { echo "FAIL #crumbs reads: $crumbs" >&2; exit 1; }
"$R" shot session

echo "== scripts/verify-bars-hold-still.sh"
status=0
scripts/verify-bars-hold-still.sh || status=$?
"$R" shot after-bars
exit "$status"
