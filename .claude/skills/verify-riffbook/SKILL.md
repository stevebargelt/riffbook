---
name: verify-riffbook
description: Launch and drive the real Riffbook Electron app (its renderer window, over the Chrome DevTools Protocol) to prove a user-facing behaviour works, with screenshots and side-effect checks as evidence. Use when a change to Riffbook's picker, Session window, Interviewer, Voice settings, Spec and Tickets or Build tab needs proof beyond `pnpm check`.
---

# Verify Riffbook

Riffbook is a local Electron app. A user touches one surface: the renderer window (Project picker, Project home, Session window). The Session engine behind it runs in a utilityProcess and real Claude Jobs run on the owner's `claude` login. Everything here drives that window through `riff.mjs`, a dependency-free CDP helper in this folder.

All commands below run from the riffbook checkout you are verifying (a worktree is fine). `R` is shorthand:

```sh
R=.claude/skills/verify-riffbook/riff.mjs
```

## Launch

```sh
pnpm install            # once per checkout
$R launch               # pnpm build, then Electron with its own userData; waits for the picker
```

It prints `ready: pid <n>, port 9333` and the evidence folder once the Project picker lists a Project. Ready means the picker has read `~/code/home/AGENTS.md` and rendered its apps, not merely that Electron started.

What launch isolates:

- `--user-data-dir=~/.cache/riffbook-verify/<run>/user-data`: Sessions, `keys.enc` and settings go there, never into the owner's `~/Library/Application Support/riffbook`. It starts empty, so there are no saved Sessions and no UI-saved keys.
- `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream`: a synthetic mic with no permission prompt, so the room is never heard (unless `--real-mic`, below).
- `--port <n>` runs a second instance side by side. `current.json` tracks one run at a time, so `stop` the first before driving a second.

Launch options, for checks that need a different start:

- `--app release/mac-arm64/Riffbook.app` runs a packaged build (after `pnpm package`) instead of building. It still inherits this shell's environment, not the bare one the Finder gives, so it doesn't prove the Finder's `PATH`.
- `--audio said.wav` plays a WAV once as the mic, so Deepgram hears real speech (16 kHz mono PCM; Azure's `riff-16khz-16bit-mono-pcm` output is one). It also turns off Chromium's audio-service sandbox, which can't read the file otherwise.
- `--home dir` gives the app another home folder. Link `code` and `Library` into it (`ln -s ~/code dir/code; ln -s ~/Library dir/Library`) so the picker and the Keychain still work, and leave out `.config` for a run with no `~/.config/riffbook/.env`. Unset `DEEPGRAM_API_KEY`, `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` (`env -u …`) as well.
- `--seed dir` copies a folder into the fresh userData first, such as a plain `keys.json` an earlier Riffbook left.
- Environment variables set on the launch (`AZURE_SPEECH_REGION=nowhere $R launch`) reach the app, which is how to check that the environment beats `.env`.
- `--real-mic` keeps the Mac's own mic in place of the fake one, for a person using the instance by voice. macOS may ask once for mic access for Electron.

**Start at the Prototype Step:** `.claude/skills/verify-riffbook/to-prototype.sh [--project riffbook-check] [--water] [--real-mic]` launches, starts a Session in the Project (the first picker entry containing that text), mutes the mic and voice unless `--real-mic`, asks for a prototype and waits until its page answers (usually about a minute; it gives up after 10). With `--water` it also asks for a "Plants" heading and a "Water" button and waits for the button. The instance stays up for you or the next drive; `riff.mjs stop` ends it. The screenshot of Riffbook's window doesn't show the Web view's page; `shot --web` does.

Add `--web` to `click`, `type`, `key`, `wait`, `text`, `eval` or `shot` to drive the Web view's page (the running prototype) in place of Riffbook's window.

What launch does not isolate (they are the real thing):

- `~/code/home/AGENTS.md` (the picker's source), the Project folders, and `gh` and `claude` logins.
- `~/.config/riffbook/.env`: if it holds keys, voice in streams the fake mic's tone to Deepgram and voice out calls Azure. Click `#mic-mute` and `#voice-mute` on entering a Session unless voice is what you are proving.

**In the agent runner** (macOS): run `scripts/runner-verify-setup.sh` once after `pnpm install` (Electron's binary, `sandbox-exec` and `ripgrep` for the prototype's Seatbelt sandbox, and Riffbook and a throwaway `riffbook-check` in `~/code/home/AGENTS.md`), then launch through `$CLAUDE_LOGIN_COMMAND` (`$CLAUDE_LOGIN_COMMAND $R launch`, or `$CLAUDE_LOGIN_COMMAND .claude/skills/verify-riffbook/to-prototype.sh --water`), so Jobs have a Claude login and Doctor shows `ok Claude login`. The Interview and prototype journeys both run there. On a Linux runner the script also fixes `chrome-sandbox`, installs the sandbox's `bubblewrap`, `socat` and `ripgrep` and starts Xvfb on `:99` (prefix each command with `DISPLAY=:99`); the prototype's page does not show in the Web view there, as the sandbox gives its dev server a network namespace of its own (#127).

## Doctor

```sh
$R doctor
```

In the agent runner, run it through the same wrapper (`$CLAUDE_LOGIN_COMMAND $R doctor`): it runs `claude auth status` in its own shell, so without the wrapper it prints `skip Claude login … none in an agent runner` even when the app has a login.

Read-only. It checks that the process we started is alive, CDP answers on our port, the window loads this checkout's `dist/` (not another clone's), or after `--app` that packaged app's own files, which screen shows, the checkout's commit, and that `claude auth status` and `gh auth status` pass. Exit 1 on any `FAIL`. Run it first whenever anything looks off.

## Drive

| Command                                            | Does                                                                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `$R click <css> [--text s]`                        | Real mouse click at the centre of the first visible match (containing `s`). Fails on missing, hidden or disabled. |
| `$R type <css> <text>`                             | Clicks the field, then inserts the text as typing would.                                                          |
| `$R key Enter\|Escape\|Tab\|Space [--shift]`       | Presses a key in the focused element.                                                                             |
| `$R wait <css> [--text s] [--gone] [--timeout ms]` | Waits (default 15 s) for a visible match, or for none. Prints the last text on failure.                           |
| `$R text <css> [--text s]`                         | Prints a match's `innerText`.                                                                                     |
| `$R eval '<js>'`                                   | Prints an expression's JSON value. Read-only use: never call app internals to make something happen.              |
| `$R shot <name>`                                   | Screenshot of the window to `<evidence>/<name>.png`.                                                              |

Stable handles are the renderer's `id`s and `aria-label`s (`src/renderer/index.html`). The ones that matter:

- Screens: `#projects-screen`, `#project-screen`, `#session-screen`, `#new-project-screen`, `#adopt-screen`; the visible one lacks `hidden`.
- Picker: `#project-list button` (pick by `--text <name>`), `#new-project`, `#adopt-repo`. Breadcrumb `#crumbs`.
- Project home: `#project-name`, `#new-session`, `#session-list`.
- Session: `#turn-text` + Enter (or `#turn-form button`) sends a turn; `#transcript`; tabs `#tab-questions`, `#tab-decisions`, `#tab-activity`, `#tab-spec`, `#tab-build`; panels `#asked`, `#queued`, `#decision-list`, `#job-list`, `#spec-title`, `#spec-body`, `#ticket-list`, `#build-list`; confirms `#send-offs` (buttons "Create Spec", "File and release", "Not now").
- Voice: `#controls-status` (the line over the controls, e.g. "Paused · mic muted"), `#pause` (Pause/Play; `key Space` with focus outside a text field), `#mic-state`, `#mic-mute`, `#mic-hold-mode`, `#voice-hush` (Esc), `#voice-skip` (Shift-Esc; was Stop), `#voice-mute`. Hush and Skip are disabled when idle and get the `flash` class for a moment when clicked; settings `#voice-settings-open` opens `dialog#voice-settings` (`#voice-settings-close` or Esc closes it) with `#key-label`/`#deepgram-key`/`#key-form`, `#azure-label`/`#azure-key`/`#azure-region`/`#azure-form`, `#hold`, `#threshold`, `#keyterms`.

The feature recipes are in [features/README.md](features/README.md). Read the matching file before driving.

## Evidence

Everything goes to `~/.cache/riffbook-verify/<run>/evidence/`: `app.log` (main and agent-host stdout and stderr) and each `shot`. Name shots with a number and the step (`03-session-empty`).

Proof standards:

- Drive the real user path: clicks and typed turns through the window. Not `eval` calls into app code, not engine tests.
- Capture the action and the result: a shot before and after, plus the `text` of the element that changed.
- Check side effects beside what's visible. Session records land in `<run>/user-data/projects/<URI-encoded Project path>/<Session id>.json`; read them with `python3 -c 'import json,sys; …'` before `stop`. Spec and Ticket confirms create real GitHub issues, so check them with `gh issue view`. Keys land in `<run>/user-data/keys.enc` (never `keys.json`).
- Check the owner's real app data is untouched: `find ~/Library/Application\ Support/riffbook/projects -newer ~/.cache/riffbook-verify/<run>/launched -name '*.json'` prints nothing.
- No mocks: the only fakes are the synthetic mic and the throwaway userData.

## Cleanup

```sh
$R stop
```

It kills the process group it spawned (never by name), deletes `<run>/user-data` and `current.json`, and keeps `<run>/evidence/`. Run it after every attempt, failed ones too. Jobs are children of the app and die with it; confirm with `ps -axo pid,command | grep -F "$(pwd)/dist"` printing nothing. GitHub issues a run created are not cleaned up: close them by hand and say so in the report.

## Helpers

`riff.mjs` (executable, Node 24, no dependencies). Its header lists every command. State: `~/.cache/riffbook-verify/current.json`.
