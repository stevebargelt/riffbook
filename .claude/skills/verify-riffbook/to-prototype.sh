#!/usr/bin/env bash
# Opens Riffbook at the Prototype Step, for a person to test from there: an isolated instance
# (its own userData; keys still come from ~/.config/riffbook/.env), a new Session in the Project,
# and a running prototype in the Web view. Then it leaves the window to you.
#
#   .claude/skills/verify-riffbook/to-prototype.sh [--project riffbook-check] [--water] [--real-mic]
#
#   --project  the first picker entry whose text (name and folder) contains this
#              (default riffbook-check, the throwaway repo)
#   --water    also has the prototype made into a "Plants" heading and a "Water" button
#   --real-mic use the Mac's mic, so you can talk to it (default: the fake mic's tone, with the mic
#              and the Interviewer's voice muted)
#
# When you're done: .claude/skills/verify-riffbook/riff.mjs stop
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
R=.claude/skills/verify-riffbook/riff.mjs
project=riffbook-check water=0 real_mic=0
while (($#)); do
  case "$1" in
    --project) [[ $# -ge 2 ]] || { echo "--project needs a value" >&2; exit 2; }; project="$2"; shift 2 ;;
    --water) water=1; shift ;;
    --real-mic) real_mic=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

# Waits up to $1 minutes for the Web view's page to show a match of the rest (riff.mjs wait args).
# Short waits in a loop: `wait --web` fails at once while there is no Web view page, and a Job's
# edit can reload or replace the page under a long one. The page must be the prototype's (http):
# Chromium's error page for a dev server that does not answer has a body too.
wait_web() {
  local minutes=$1
  shift
  local deadline=$((SECONDS + minutes * 60))
  while ((SECONDS < deadline)); do
    $R wait "$@" --web --timeout 2000 >/dev/null 2>&1 &&
      [[ "$($R eval --web 'location.protocol' 2>/dev/null)" == '"http:"' ]] && return 0
    sleep 3
  done
  return 1
}

if ((real_mic)); then $R launch --real-mic; else $R launch; fi
$R click '#project-list button' --text "$project"
$R wait '#project-screen'
$R click '#new-session'
$R wait '#session-screen'
if ((!real_mic)); then
  # The fake mic's tone would otherwise stream to Deepgram, and Azure speak, for the whole run.
  $R click '#mic-mute'
  $R click '#voice-mute'
fi
$R type '#turn-text' 'Prototype the watering screen while we talk'
$R key Enter
echo "asked for a prototype; waiting up to 10 minutes for its page (usually about one)…"
wait_web 10 body || { echo "no prototype page after 10 minutes; see the Activity tab" >&2; exit 1; }
echo "prototype is up: $($R eval --web 'location.href' | tr -d '"')"

if ((water)); then
  $R type '#turn-text' 'Make the prototype a main element holding a heading "Plants" and a button "Water" that shows an alert "watered"'
  $R key Enter
  echo "asked for the Water button; waiting up to 10 minutes for it…"
  wait_web 10 button --text Water || { echo "no Water button after 10 minutes; see the Activity tab" >&2; exit 1; }
fi

$R shot to-prototype >/dev/null
echo "Ready: the Riffbook window is yours. Stop it with: $R stop"
