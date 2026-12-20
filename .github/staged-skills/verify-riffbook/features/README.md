# Riffbook verification map

The maintained source for verifying Riffbook's user-facing behaviour. Read this index, then drive the matching feature file with `riff.mjs` (see `../SKILL.md`).

## Baseline preconditions

- `$R launch` from the checkout under test has printed `ready`, and `$R doctor` passes.
- The run's userData is fresh: no Sessions, no UI-saved keys.
- `~/code/home/AGENTS.md` lists Riffbook (`~/code/riffbook`) under `## Apps`.
- Never drive an instance this run did not launch.

## Driving conventions

- Start each recipe at the Project picker unless it says otherwise. Return there with `$R click '#crumbs button' --text Projects`.
- Pick Projects with `--text <name>`, never by list position.
- On entering a Session, mute voice out with `#voice-mute` (and voice in with `#mic-mute` unless the recipe proves voice in), so a run neither speaks nor streams audio. Both are toggles that keep their state across Sessions in one run, so click each only while its `aria-pressed` is `"false"`: `$R eval '["mic-mute","voice-mute"].map((i) => document.getElementById(i).getAttribute("aria-pressed"))'`. On a reopened Session they are already muted, and clicking them again turns them back on.
- Agent replies take seconds: `wait` with `--timeout 90000` for anything a Job produces.

## Proof and skip reporting

- Shot before and after each action, plus `text` of what changed.
- Side effects: the Session record in the run's userData, GitHub issues via `gh`, files on disk.
- Report an entry point you could not reach with the command tried and the unmet precondition. Do not report it as verified through another path.

## Feature entry contract

Each file: an H1, one paragraph, then `Sub-features`, `How to get to it (user POV)`, `Driving it with riff.mjs` (starting `Preconditions:`), `Gotchas`.

## Features

- [Projects and Sessions](./projects-and-sessions.md): picker, Project home, new and reopened Sessions, breadcrumb.
- [Interview](./interview.md): typed turns, the Interviewer's questions, Conductor switches and pins, "How's it going?". Proven 2026-12-20.
- [Voice settings](./voice-settings.md): key sources, read-only overrides, saving encrypted keys, hold and threshold.
- [Spec and Tickets](./spec-and-tickets.md): the on-screen confirms that create GitHub issues.

Not mapped yet: the Build tab (`#tab-build`, `#build-list`, `#build-dev`), the Web view (`aside#web-view`, `#prototype-list`, `#web-frame`; reached with `to-prototype.sh`, see `../SKILL.md`), and Project home's "Building now" (`#building-now`).
