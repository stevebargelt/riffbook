# Riffbook

Talk an idea through by voice. An agent interviews you, picks the right skill as it listens, and a spec, tickets and an ever-sharper prototype take shape beside the conversation.

Planning: the issue labelled `wayfinder:map` and the v1 spec ([#21](https://github.com/stevebargelt/riffbook/issues/21)). Terms are as in [GLOSSARY.md](GLOSSARY.md).

## Run it

Needs Node 24 and pnpm (`corepack enable` installs the version `package.json` pins).

```sh
pnpm install
pnpm start      # builds into dist/ and opens the Riffbook window
```

Riffbook opens on the Project picker: the apps in the home repo's `AGENTS.md` (`~/code/home/AGENTS.md`), each a repo the agent runner can build, and no other repo under `~/code`. An app is a pointer line, ``- <name> (<what it is>): `<folder>`. …`` (as "New project…" and "Adopt repo…" write it, the `(<what it is>)` optional) or a ``| <name> | `<folder>` |`` row of the Apps table the Kit's create-home writes, whose folder (absolute or `~/…`) exists. Picking one opens its Project home, which lists its Sessions (newest first, with their state) and starts a new one. A `Projects › Project › Session` breadcrumb runs along the top. A Session stays in the Project it was started in; a Done one opens to read, any other to continue (a Building one goes back to Talking).

"New project…" on the picker asks for a repo name and a few words of what it is, then shows on screen what one click will do: create the **public** GitHub repo on your `gh` login, described as what you typed (`gh repo create <name> --public --clone --description <what it is>`), clone it to `~/code/<name>`, and add its pointer line, ``- <name> (<what it is>): `~/code/<name>`. Clone from <remote> if missing. Public.``, as the last item of the `## Apps` list in the home repo's `AGENTS.md` (`~/code/home/AGENTS.md`), before whatever follows the list. `<remote>` takes the form the list's other lines use (`git@github.com:<owner>/<name>.git`, say), or is the `https://github.com/<owner>/<name>` URL `gh` prints when they show none. "Create public repo" does all three and opens the new Project's home; it is never done by voice, and the screen stays put until it has finished. Riffbook refuses, before anything is created, a name that is not 1 to 100 letters, digits, `-`, `_` or `.`, starts with `.` or `-`, or ends in `.git`, a name already under `~/code`, a blank "what it is", and a home `AGENTS.md` that is missing or has no `## Apps` list (it never makes or restructures that file). A name already on your GitHub account is refused by `gh`. Whenever `gh` fails, the screen says why. If it made the repo but did not clone it (whether `gh` failed or not), the screen also gives the command that finishes the job, and if home's `AGENTS.md` cannot be written it gives the pointer line to add by hand.

"Adopt repo…" on the picker makes an existing local clone a Project. Pick its folder: one already listed in home's `AGENTS.md` just opens its Project home, and one whose `origin` is not on GitHub is refused, saying why. For any other, the screen shows what one click will do, and nothing is written or run until "Adopt repo" is clicked (never by voice): add its pointer line, ``- <name>: `<folder>`. Clone from <remote> if missing.`` (the remote in the form the list's other lines use, as for "New project…"), as the last item of the `## Apps` list in `~/code/home/AGENTS.md`, then run the Kit's installer, `<Kit clone>/runners/github-actions/bin/install-agent-action <folder name>`, with `AGENT_CLONE_ROOT` set to the clone's parent folder and `AGENT_HELPERS` to `~/bin`. The Kit clone is the one home's `AGENTS.md` names ("The Kit's clone on this machine: `<path>`"), else `~/code/stevieb-kit`; if its installer is missing, or home's `AGENTS.md` is missing or has no `## Apps` list, nothing is changed. The screen then shows the installer's pull request link (or says it opened none), what it printed, and a checklist of what is left for you: merge that pull request, set the repo's `CLAUDE_CODE_OAUTH_TOKEN` and `WORKFLOW_INSTALL_TOKEN` secrets, and turn on auto-merge (the Kit's runner setup doc, step 7). The repo is in the picker from then on. If the installer fails, the pointer line stays, and the screen says why and gives the command that finishes the job; "Adopt repo" can be clicked again.

Each Session's record (Playbook, Jobs, Decisions) and transcript are kept in Riffbook's app data, Electron's `userData` folder (`~/Library/Application Support/riffbook` on a Mac), under `projects/<the Project's path, URI-encoded>/<Session id>.json`. (An `added-folders.json` left by an earlier Riffbook's "Add folder…" is no longer read.) Nothing is written inside a Project, so none of it is ever committed, and audio is never stored.

The Session window is layout A: the Interview pane at a fixed width, the Work pane, and the Web view as a thin rail. Type a turn in the box at the foot of the Interview pane (Enter sends, Shift-Enter adds a line) and it appears in the transcript, routed through the Session engine. The first turn starts the Interviewer, a `grilling` Job, and the Conductor beside it. The Interviewer's questions fill the Questions tab (blocking, then useful, then nice-to-know), and with no voice yet the top question is shown in the transcript after each of your turns, one per turn. After each turn the Conductor may switch the Interviewer (announced in one line before the new one's first question) or start and stop background Jobs. Say what you want in plain words ("let's grill this instead", "stop the research", "stay in grilling", "you can switch again"); each override or pin is listed in the Decisions tab. The Activity tab lists every Job and the Conductor with its purpose, what has happened to it in order (started, changed course, stopped or failed), and its text. Leaving the Session (the breadcrumb) closes its Interviewer, its background Jobs and its Conductor; its transcript is kept, and the next turn after reopening it starts a fresh Interviewer on the Playbook's first, given the transcript so far so it carries on from there.

The Session follows the Discovery Playbook in [`src/playbooks/discovery.json`](src/playbooks/discovery.json): the Skills Jobs may run, the ones that may be Interviewer (the first starts) and the route of Steps. Edit it and run `pnpm start` again; a Playbook that names an interviewer or Step Skill it does not allow stops the agent host at start.

Jobs run on your own `claude` login (any `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_PROFILE` is removed from their environment) and load stevieb-kit, mattpocock-skills and pstack from `~/.claude/plugins/installed_plugins.json`. With no login, the Interview pane asks you to run `claude auth login` in a terminal; Riffbook never signs you in itself. If the Interviewer's plugin (mattpocock-skills) is not installed, or a turn ends on any other error, the Interview pane says why the Interviewer stopped, and your next turn starts a fresh one.

**Talking.** Open **Voice settings** at the foot of the Interview pane and paste your Deepgram key once; it is saved in `keys.json` in Riffbook's app data folder (on macOS `~/Library/Application Support/riffbook`), readable only by you, never in the repo. The mic opens with the window (macOS asks for permission the first time; **Start mic** retries), and is heard only while a Session is open and not Done. Your words appear in grey under the transcript as you speak. The turn ends 1.5 s after Deepgram Flux hears its end, unless you carry on; saying "go ahead" at the end of what you say ends it at once. **Mute** stops sending audio; **Hold to talk** sends it only while you hold the button or the `` ` `` key. Muting or letting go of the key mid-turn ends the turn with what was heard. The hold, the end-of-turn threshold and keyterms (domain words Flux should expect) are in Voice settings and apply at once; the open Project's name is always sent as a keyterm too. If Flux cannot be reached (a wrong key, no network), Riffbook waits 5 s before trying again on the next audio, or tries at once when you save a new key. If Flux closes the connection mid-turn, the turn ends with the words heard so far.

### Package it as a Mac app

On an Apple silicon Mac:

```sh
pnpm package    # builds, then writes release/mac-arm64/Riffbook.app (signed ad hoc)
```

Open `release/mac-arm64/Riffbook.app` from the Finder by double-clicking it. It is signed ad hoc and not notarized. A copy you built yourself opens without a warning. A copy you downloaded may be blocked: then choose System Settings → Privacy & Security → **Open Anyway**. The Agent SDK and its darwin-arm64 `claude` binary are unpacked beside `app.asar`, in `app.asar.unpacked`, and Jobs run that binary from there. An app opened from the Finder gets a bare `PATH`, so each Job gets the one your interactive login shell (`$SHELL -ilc`) sets, and `git`, `gh` and `node` work in it.

### Check "Adopt repo…" live

CI runs it only against a stand-in installer. To check it, sign in to GitHub (`gh auth status` shows you are) and pick a clone of one of your GitHub repos that is not in home's `AGENTS.md` (`~/code/home/AGENTS.md`) yet (say `gh repo clone <you>/riffbook-check ~/code/riffbook-check`, after making it with "New project…" and deleting its line). Run `pnpm start`, click "Adopt repo…" and pick its folder: the screen shows the confirm, and `~/code/home/AGENTS.md` is unchanged. Click "Adopt repo": within a few minutes the screen shows the installer's pull request link and the checklist, the last item of the `## Apps` list in `~/code/home/AGENTS.md` is the repo's pointer line, `gh pr list --repo <you>/riffbook-check --head ci/agent-runner` lists the pull request, and the picker lists the repo. "Adopt repo…" on the same folder again opens its Project home with no confirm. Then try a folder whose origin is not on GitHub (`git init /tmp/no-remote`): the screen says it has no GitHub remote and offers no confirm.

### Check the packaged app live

Run `pnpm package`, open `release/mac-arm64/Riffbook.app` from the Finder and do the Interviewer check below in it. Then check a Job's tools: `ps -E -o command= -p $(pgrep -f 'app.asar.unpacked/.*claude' | head -1) | tr ' ' '\n' | grep '^PATH='` prints the Job's `PATH`, which matches `zsh -ilc 'echo PATH=$PATH'`, and running `PATH=<that value> sh -c 'command -v git gh node'` prints all three.

### Check the Interviewer live

CI never runs the real Agent SDK. To check it, sign in (`claude auth status` shows you are), run `pnpm start`, pick a Project in the Project picker, click **New Session** on its Project home, type "A tiny app that reminds me to water my plants" and send it. Within about 20 seconds a question appears in the transcript and the Questions tab lists it with its tag, recommended answer and long form. Answer it; the next question appears after your turn.

Then check the Conductor: send "stay in grilling". Within about 20 seconds the Decisions tab shows "Pin the Interviewer: grilling". Send "you can switch again, let's map this out with wayfinder": the Decisions tab adds the switch, the transcript says one line announcing it before the next question, and the Activity tab shows the grilling Job stopped and a wayfinder Job running.

### Check voice in live

CI has no mic and no Deepgram key. To check it, have a Deepgram API key (console.deepgram.com → **API Keys**), run `pnpm start` and allow the microphone when macOS asks. Pick a Project, click **New Session**, open **Voice settings** at the foot of the Interview pane, paste the key into **Deepgram key** and click **Save**: the label reads "Deepgram key (saved)" and the mic state "Listening". Say "I want a recipe app" and stop: the words show in grey under the transcript as you speak, and about 1.5 s after you stop they move into the transcript as your turn. Say "make it dark mode, go ahead": "make it dark mode" is a turn at once. Set **End-of-turn hold (s)** to `4` and press Tab, then speak: the turn now ends about 4 s after you stop. Click **Mute** and speak: no grey words appear. `ls -l ~/Library/Application\ Support/riffbook/keys.json` prints a line starting `-rw-------`.

### Check "New project…" live

CI runs it only against a stand-in `gh`. To check it, sign in to GitHub (`gh auth status` shows you are), make sure `~/code/home/AGENTS.md` has its `## Apps` list, run `pnpm start`, click "New project…", type a name you do not have yet (say `riffbook-check`) and what it is (say `Riffbook check`) and click Next: the screen lists what it will do, and nothing exists yet (`gh repo view riffbook-check` fails). Click "Create public repo": the Project home for `riffbook-check` opens, `gh repo view riffbook-check --json visibility,description` says `PUBLIC` and `Riffbook check`, `~/code/riffbook-check/.git` exists, and `git -C ~/code/home diff` shows one added line, ``- riffbook-check (Riffbook check): `~/code/riffbook-check`. Clone from <remote> if missing. Public.``, as the last item of the `## Apps` list. Delete the repo afterwards with `gh repo delete riffbook-check`, the folder, and the line (`git -C ~/code/home checkout AGENTS.md`).

## Test it

```sh
pnpm test       # the Session engine, Job setup, the Flux adapter and the app's wiring (Vitest)
pnpm check      # everything CI runs: typecheck, format check, tests, build
pnpm format     # fix formatting (Prettier)
```

## How it fits together

```mermaid
flowchart LR
  subgraph main["main process (src/main)"]
    W[windows]
  end
  subgraph host["agent host utilityProcess (src/agent-host)"]
    E["Session engine (src/engine)"]
    A["adapters: clock, Projects (home's AGENTS.md, git, gh, the Kit's installer),<br/>app data, turn events, keys, speech, Jobs, issues, prototypes"]
    E --> A
  end
  subgraph renderer["renderer (src/renderer)"]
    P[panes]
  end
  W -- "forks (with the app-data folder); hands each end a MessagePort" --> host
  host -- "choose-folder" --> W
  W -- "folder-chosen" --> host
  W -. loads .-> renderer
  P -- "the owner's moves: typed-turn, pick-project, adopt-repo, new-project, …<br/>and voice: audio, mic, settings, deepgram-key" --> E
  A -- "WebSocket" --> F[Deepgram Flux]
  E -- "view-model only" --> P
```

- **Main process** (`src/main`): opens the window, forks the agent host (telling it the app-data folder in `RIFFBOOK_APP_DATA`, where Sessions and the owner's keys live), shows the "Adopt repo…" folder dialog when the agent host asks for one, and joins the agent host to the renderer with a `MessageChannelMain`, a fresh one on each page load. The names the port travels under are in `src/shared/ports.ts`, shared by all three processes and the preload.
- **Agent host** (`src/agent-host`): owns the Session engine. `renderer-link.ts` is all the renderer can say to it (the owner's moves: `typed-turn`, `pick-project`, `adopt-repo`, `confirm-adopt`, `new-project` and the rest; and the voice front: mic `audio` frames, `mic`, `settings`, `deepgram-key`) and all it says back (`view-model`). `flux.ts` is speech-to-text: Deepgram Flux over a WebSocket. `world.ts` holds the real adapters and is the only reader of the clock, the environment, the network and the owner's keys. The adapters it builds read and write the disk: `app-data.ts` keeps Sessions in the app-data folder, `home-apps.ts` reads the Projects from the home repo's `AGENTS.md` (`~/code/home/AGENTS.md`) and adds pointer lines to its `## Apps` list, `new-project.ts` makes "New project…" with the owner's `gh`, `adopt-repo.ts` reads a clone's GitHub remote with `git` and runs the Kit's installer for "Adopt repo…" (each found on the owner's login shell's PATH), and `world.ts` itself reads the installed plugins list and keeps `keys.json`. `sdk-jobs.ts` is the Jobs adapter: each Job is one Agent SDK `query()` in streaming-input mode, whose `ask`, `drop`, `reply` and `course` tools (an in-process MCP server named `riff`) are its only way to put questions to the owner. The Conductor is a query too, with no Skill or plugins, whose only tools are `start_job`, `stop_job`, `switch_interviewer`, `pin` and `unpin`. `job-setup.ts` builds each Job's environment (with the `PATH` read from the login shell's output), plugin list and voice contract, and works out which `claude` binary a packaged Job runs. The SDK is kept out of the bundle and loaded from `node_modules`; in the packaged app, `world.ts` points each Job at the `claude` binary in `app.asar.unpacked`, since one inside `app.asar` cannot be run.
- **Session engine** (`src/engine`): every Session rule, behind `createSessionEngine(adapters, playbook)`. It starts the open Session's Interviewer and Conductor, keeps the question queue, and enforces that only the Job that asked a question can drop it. It holds the Conductor's rules: no routing while the owner is talking (between the turn events' StartOfTurn and EndOfTurn; a typed turn arrives whole), exactly one Interviewer, a pinned Interviewer switched only at the owner's word, no two running Jobs with the same purpose, and a Decision for each override. It reaches the world only through the adapters in `adapters.ts`; `fakes.ts` has a fake for each, including a `FakeClock`, and the tests drive the engine through its interface with them.
- **Renderer** (`src/renderer`): draws the view model, setting text as text, never HTML. It has no Node (`contextIsolation`, `sandbox`); its preload only forwards the port. It captures the mic (echo-cancelled, 16 kHz) and `mic-worklet.js` cuts it into 80 ms linear16 frames for the agent host.
- **Turn-taking** lives in the Session engine: Flux's `EndOfTurn` starts the hold, new words or `StartOfTurn` cancel it, "go ahead" ends the turn at once and sends Flux `ForceEndTurn`. A finished spoken turn and a typed one take the same path from there: the first starts the open Session's Interviewer and the Conductor, later ones go to them. The mic is heard only while a Session is open and not Done; leaving a Session drops its unfinished spoken words.
