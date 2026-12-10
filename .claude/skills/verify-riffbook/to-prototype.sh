#!/usr/bin/env bash
# Opens Riffbook at the prototype stage, for a person to test from there: an isolated instance
# (its own userData; keys still come from ~/.config/riffbook/.env), a new Session in the Project,
# and a running prototype in the Web view. Then it leaves the window to you.
#
#   .claude/skills/verify-riffbook/to-prototype.sh [--project riffbook-check] [--water] [--real-mic]
#
#   --project  the picker entry to use (default riffbook-check, the throwaway repo)
#   --water    also has the prototype made into a "Plants" heading and a "Water" button
#   --real-mic use the Mac's mic, so you can talk to it (default: a silent fake mic)
#
# When you're done: .claude/skills/verify-riffbook/riff.mjs stop
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
R=.claude/skills/verify-riffbook/riff.mjs
project=riffbook-check water=0 mic=()
while (($#)); do
  case "$1" in
    --project) project="$2"; shift 2 ;;
    --water) water=1; shift ;;
    --real-mic) mic=(--real-mic); shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

$R launch "${mic[@]}"
$R click '#project-list button' --text "$project"
$R click '#new-session'
$R wait '#session-screen'
$R type '#turn-text' 'Prototype the watering screen while we talk'
$R key Enter
echo "asked for a prototype; waiting for its page (a few minutes)…"
for _ in $(seq 1 120); do
  $R wait body --web --timeout 1000 >/dev/null 2>&1 && break
  sleep 4
done
$R wait body --web --timeout 1000 >/dev/null || { echo "no prototype page after 8 minutes; see the Activity tab" >&2; exit 1; }
echo "prototype is up: $($R eval --web 'location.href' | tr -d '"')"

if ((water)); then
  $R type '#turn-text' 'Make the prototype a main element holding a heading "Plants" and a button "Water" that shows an alert "watered"'
  $R key Enter
  echo "asked for the Water button; waiting for it…"
  $R wait button --web --text Water --timeout 480000
fi

$R shot to-prototype >/dev/null
echo "Ready: the Riffbook window is yours. Stop it with: $R stop"
