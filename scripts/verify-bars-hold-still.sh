#!/usr/bin/env bash
# Proves the Interview pane's bars hold still (#129) in the real app, driven by verify-riffbook's
# riff.mjs: it sets every combination of Pause, Mute, Mute voice, Pick and Hold to talk by real
# clicks and prints each visible button's offsetLeft and offsetTop per bar. It fails if any button
# moves from where it was with every toggle off, or if any bar's buttons sit on more than one line.
# Run it from the checkout in an open, empty Session window (`riff.mjs launch`, a Project, New
# Session); it leaves every toggle off again.
set -euo pipefail
R=.claude/skills/verify-riffbook/riff.mjs

# Every visible button in each bar ("id@left,top") and how many lines the bar's children sit on.
# A bar centres its children, so a line is counted from the distance between their centres: one on
# the first line's centre is within a pixel of it (0 lines away), never on a rounding edge.
read -r -d '' MEASURE <<'JS' || true
JSON.stringify([...document.querySelectorAll("#session-screen .mic-bar")].map((bar) => {
  const shown = [...bar.children].filter((el) => el.offsetParent !== null);
  const centre = (el) => el.offsetTop + el.offsetHeight / 2;
  return {
    buttons: shown.filter((el) => el.tagName === "BUTTON").map((el) => `${el.id}@${el.offsetLeft},${el.offsetTop}`),
    lines: new Set(shown.map((el) => Math.round((centre(el) - centre(shown[0])) / shown[0].offsetHeight))).size,
  };
}))
JS

# Reads what the renderer has drawn (its aria-pressed), so setting a toggle waits for its render.
pressed() { [ "$($R eval "document.querySelector('#$1').getAttribute('aria-pressed')")" = '"true"' ]; }
set_toggle() { # id on|off
  local want=false
  [ "$2" = on ] && want=true
  if { pressed "$1" && [ "$want" = false ]; } || { ! pressed "$1" && [ "$want" = true ]; }; then
    $R click "#$1" >/dev/null
    $R wait "#$1[aria-pressed=\"$want\"]" >/dev/null
  fi
}

# Pause mutes the mic, so it is set before Mute, which then leaves the mic as wanted.
toggles=(pause mic-mute voice-mute pick mic-hold-mode)
for id in "${toggles[@]}"; do set_toggle "$id" off; done
baseline="$($R eval "$MEASURE")"
echo "all off: $baseline"
failed=0
combinations=0
for ((mask = 1; mask < 1 << ${#toggles[@]}; mask++)); do
  name=""
  for i in "${!toggles[@]}"; do
    state=off
    if ((mask >> i & 1)); then
      state=on
      name+="${toggles[$i]} "
    fi
    set_toggle "${toggles[$i]}" "$state"
  done
  now="$($R eval "$MEASURE")"
  verdict="$(node -e '
    const [base, now] = process.argv.slice(1).map((s) => JSON.parse(JSON.parse(s)));
    const at = new Map(base.flatMap((bar) => bar.buttons.map((b) => b.split("@"))));
    const moved = now
      .flatMap((bar) => bar.buttons.map((b) => b.split("@")))
      .filter(([id, pos]) => at.has(id) && at.get(id) !== pos)
      .map(([id, pos]) => `${id} ${at.get(id)} -> ${pos}`);
    const wrapped = now.flatMap((bar, i) => (bar.lines > 1 ? [`bar ${i} wraps`] : []));
    const problems = [...moved, ...wrapped];
    console.log(problems.length ? `FAIL ${problems.join("; ")}` : "ok");
  ' "$baseline" "$now")"
  combinations=$((combinations + 1))
  echo "${verdict%% *} with ${name% } on: $now"
  if [ "$verdict" != ok ]; then
    echo "  $verdict"
    failed=1
  fi
done
for id in "${toggles[@]}"; do set_toggle "$id" off; done
if [ "$failed" = 0 ]; then
  echo "PASS: no button moved and no bar wrapped in $combinations combinations"
else
  echo "FAIL"
  exit 1
fi
