# Riffbook

Talk an idea through by voice. An agent interviews you, picks the right skill as it listens, and a spec, tickets and an ever-sharper prototype take shape beside the conversation.

Planning: the issue labelled `wayfinder:map` and the v1 spec ([#21](https://github.com/stevebargelt/riffbook/issues/21)). Terms are as in [GLOSSARY.md](GLOSSARY.md).

## Run it

Needs Node 24 and pnpm (`corepack enable` installs the version `package.json` pins).

```sh
pnpm install
pnpm start      # builds into dist/ and opens the Riffbook window
```

Riffbook opens on the Project picker: the git repos directly under `~/code`, and any folder added with "Add folder…". Picking one opens its Project home, which lists its Sessions (newest first, with their state) and starts a new one. A `Projects › Project › Session` breadcrumb runs along the top. A Session stays in the Project it was started in; a Done one opens to read, any other to continue (a Building one goes back to Talking).

"New project…" on the picker asks for a repo name and a few words of what it is, then shows on screen what one click will do: create the **public** GitHub repo on your `gh` login, described as what you typed (`gh repo create <name> --public --clone --description <what it is>`), clone it to `~/code/<name>`, and add its pointer line, ``- <name> (<what it is>): `~/code/<name>`. Clone from <remote> if missing. Public.``, as the last item of the `## Apps` list in the home repo's `AGENTS.md` (`~/code/home/AGENTS.md`), before whatever follows the list. `<remote>` takes the form the list's other lines use (`git@github.com:<owner>/<name>.git`, say), or is the `https://github.com/<owner>/<name>` URL `gh` prints when they show none. "Create public repo" does all three and opens the new Project's home; it is never done by voice, and the screen stays put until it has finished. Riffbook refuses, before anything is created, a name that is not 1 to 100 letters, digits, `-`, `_` or `.`, starts with `.` or `-`, or ends in `.git`, a name already under `~/code`, a blank "what it is", and a home `AGENTS.md` that is missing or has no `## Apps` list (it never makes or restructures that file). A name already on your GitHub account is refused by `gh`. Whenever `gh` fails, the screen says why. If it made the repo but did not clone it (whether `gh` failed or not), the screen also gives the command that finishes the job, and if home's `AGENTS.md` cannot be written it gives the pointer line to add by hand.

Each Session's record (Playbook, Jobs, Decisions) and transcript are kept in Riffbook's app data, Electron's `userData` folder (`~/Library/Application Support/riffbook` on a Mac), under `projects/<the Project's path, URI-encoded>/<Session id>.json`, with the added folders in `added-folders.json`. Nothing is written inside a Project, so none of it is ever committed, and audio is never stored.

The Session window is layout A: the Interview pane at a fixed width, the Work pane, and the Web view as a thin rail. Type a turn in the box at the foot of the Interview pane (Enter sends, Shift-Enter adds a line) and it appears in the transcript, routed through the Session engine. The first turn starts the Interviewer, a `grilling` Job, and the Conductor beside it. The Interviewer's questions fill the Questions tab (blocking, then useful, then nice-to-know), and the top question is said aloud and added to the transcript after each of your turns, one per turn. After each turn the Conductor may switch the Interviewer (announced in one line before the new one's first question) or start and stop background Jobs. Say what you want in plain words ("let's grill this instead", "stop the research", "stay in grilling", "you can switch again"); each override or pin is listed in the Decisions tab. While the Interviewer is pinned, the Conductor may suggest one switch per pin, queued as a nice-to-know question; say yes and it switches. Ask "How's it going?" and Riffbook says what the Interviewer and each background Job are doing, and which have finished. A background Job that finishes its purpose is announced once, aloud and in the transcript, at the gap after your next turn (at once, if that gap is still open), and closed. The Activity tab lists every Job and the Conductor with its purpose, what has happened to it in order (started, changed course, finished, stopped or failed), and its text. Leaving the Session (the breadcrumb) closes its Interviewer, its background Jobs and its Conductor; its transcript is kept, and the next turn after reopening it starts a fresh Interviewer on the Playbook's first, given the transcript so far so it carries on from there.

The Session follows the Discovery Playbook in [`src/playbooks/discovery.json`](src/playbooks/discovery.json): the Skills Jobs may run, the ones that may be Interviewer (the first starts) and the route of Steps. Every Job is given its allowed Skills as the Agent SDK's `skills` option, so a Job sees only those; the Conductor gets none. Edit it and run `pnpm start` again; a Playbook that names an interviewer or Step Skill it does not allow stops the agent host at start.

Jobs run on your own `claude` login (any `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_PROFILE` is removed from their environment) and load stevieb-kit, mattpocock-skills and pstack from `~/.claude/plugins/installed_plugins.json`. With no login, the Interview pane asks you to run `claude auth login` in a terminal; Riffbook never signs you in itself. If the Interviewer's plugin (mattpocock-skills) is not installed, or a turn ends on any other error, the Interview pane says why the Interviewer stopped, and your next turn starts a fresh one.

**Talking.** Open **Voice settings** at the foot of the Interview pane and paste your Deepgram key once; it is saved in `keys.json` in Riffbook's app data folder (on macOS `~/Library/Application Support/riffbook`), readable only by you, never in the repo. The mic opens with the window (macOS asks for permission the first time; **Start mic** retries), and is heard only while a Session is open and not Done. Your words appear in grey under the transcript as you speak. The turn ends 1.5 s after Deepgram Flux hears its end, unless you carry on; saying "go ahead" at the end of what you say ends it at once. **Mute** stops sending audio; **Hold to talk** sends it only while you hold the button or the `` ` `` key. Muting or letting go of the key mid-turn ends the turn with what was heard. The hold, the end-of-turn threshold and keyterms (domain words Flux should expect) are in Voice settings and apply at once; the open Project's name is always sent as a keyterm too. If Flux cannot be reached (a wrong key, no network), Riffbook waits 5 s before trying again on the next audio, or tries at once when you save a new key. If Flux closes the connection mid-turn, the turn ends with the words heard so far.

**The agent's voice.** Paste your Azure Speech key and its region (the Speech resource's **Keys and Endpoint** page in the Azure portal, say `eastus`) under **Azure Speech key** in Voice settings once; they are kept in `keys.json` beside the Deepgram key. Riffbook speaks with Azure AI Speech's `en-US-AvaMultilingualNeural` voice, as 16 kHz PCM streamed to the window and played there; wear headphones, the v1 default, so the mic does not hear it. With no key, or when Azure refuses, each line is shown and not spoken. The Session engine decides when the agent speaks: the top queued question at the gap after your turn, one line per turn, never while you talk and never after a silence; a line waits for the one before it to be heard. A turn the Interviewer takes as a direct question (it calls its `thinking` tool) plays a soft thinking cue until its `reply`. Talking over the agent stops it on the first word that is not a backchannel ("mm-hm", "yeah", "okay"); the line keeps only what you heard, ends in a dash in the transcript, and the Jobs read it as cut off. Lines that were waiting behind the one stopped are shown, not spoken. **Hush** (Esc) stops the voice and the work goes on; **Stop** (Shift-Esc) also halts the Interviewer's turn, so its late question is not owed and a late reply is shown, not spoken, until your next turn; **Mute voice** shows the agent's lines without speaking them, so a Session runs by text.

### Package it as a Mac app

On an Apple silicon Mac:

```sh
pnpm package    # builds, then writes release/mac-arm64/Riffbook.app (signed ad hoc)
```

Open `release/mac-arm64/Riffbook.app` from the Finder by double-clicking it. It is signed ad hoc and not notarized. A copy you built yourself opens without a warning. A copy you downloaded may be blocked: then choose System Settings → Privacy & Security → **Open Anyway**. The Agent SDK and its darwin-arm64 `claude` binary are unpacked beside `app.asar`, in `app.asar.unpacked`, and Jobs run that binary from there. An app opened from the Finder gets a bare `PATH`, so each Job gets the one your interactive login shell (`$SHELL -ilc`) sets, and `git`, `gh` and `node` work in it.

### Check the packaged app live

Run `pnpm package`, open `release/mac-arm64/Riffbook.app` from the Finder and do the Interviewer check below in it. Then check a Job's tools: `ps -E -o command= -p $(pgrep -f 'app.asar.unpacked/.*claude' | head -1) | tr ' ' '\n' | grep '^PATH='` prints the Job's `PATH`, which matches `zsh -ilc 'echo PATH=$PATH'`, and running `PATH=<that value> sh -c 'command -v git gh node'` prints all three.

### Check the Interviewer live

CI never runs the real Agent SDK. To check it, sign in (`claude auth status` shows you are), run `pnpm start`, pick a Project in the Project picker, click **New Session** on its Project home, type "A tiny app that reminds me to water my plants" and send it. Within about 20 seconds a question appears in the transcript and the Questions tab lists it with its tag, recommended answer and long form. Answer it; the next question appears after your turn.

Then check the Conductor: send "stay in grilling". Within about 20 seconds the Decisions tab shows "Pin the Interviewer: grilling". Send "you can switch again, let's map this out with wayfinder": the Decisions tab adds the switch, the transcript says one line announcing it before the next question, and the Activity tab shows the grilling Job stopped and a wayfinder Job running. Send "How's it going?": within about 20 seconds the transcript says "wayfinder is interviewing you." and what runs in the background.

### Check voice in live

CI has no mic and no Deepgram key. To check it, have a Deepgram API key (console.deepgram.com → **API Keys**), run `pnpm start` and allow the microphone when macOS asks. Pick a Project, click **New Session**, open **Voice settings** at the foot of the Interview pane, paste the key into **Deepgram key** and click **Save**: the label reads "Deepgram key (saved)" and the mic state "Listening". Say "I want a recipe app" and stop: the words show in grey under the transcript as you speak, and about 1.5 s after you stop they move into the transcript as your turn. Say "make it dark mode, go ahead": "make it dark mode" is a turn at once. Set **End-of-turn hold (s)** to `4` and press Tab, then speak: the turn now ends about 4 s after you stop. Click **Mute** and speak: no grey words appear. `ls -l ~/Library/Application\ Support/riffbook/keys.json` prints a line starting `-rw-------`.

### Check voice out live

CI has no speakers and no Azure key. To check it, have an Azure Speech resource (portal.azure.com → your Speech resource → **Keys and Endpoint**: **KEY 1** and **Location/Region**) and the Deepgram key from the check above, wear headphones, and run `pnpm start`. Open **Voice settings**, paste the key into **Azure Speech key**, type the region (say `eastus`) and click **Save**: the label reads "Azure Speech key (saved)". Start a Session and say "A tiny app that reminds me to water my plants", then stop: after the first question arrives, say an answer and stop; the next question is heard about 2 s after you stop. While it speaks, say "mm-hm": it carries on. Say "wait, actually": it stops at once, and its line in the transcript ends in a dash where you cut it. Ask "what do you think, web or native?": a soft pulsing tone plays until the spoken answer. While a line plays, press Esc: it stops and the next turn still gets its question. Press Shift-Esc mid-answer: it stops and no question follows. Click **Mute voice** and send a turn: the question shows in the transcript and nothing is heard. `ls -l ~/Library/Application\ Support/riffbook/keys.json` still prints a line starting `-rw-------`.

### Check "New project…" live

CI runs it only against a stand-in `gh`. To check it, sign in to GitHub (`gh auth status` shows you are), make sure `~/code/home/AGENTS.md` has its `## Apps` list, run `pnpm start`, click "New project…", type a name you do not have yet (say `riffbook-check`) and what it is (say `Riffbook check`) and click Next: the screen lists what it will do, and nothing exists yet (`gh repo view riffbook-check` fails). Click "Create public repo": the Project home for `riffbook-check` opens, `gh repo view riffbook-check --json visibility,description` says `PUBLIC` and `Riffbook check`, `~/code/riffbook-check/.git` exists, and `git -C ~/code/home diff` shows one added line, ``- riffbook-check (Riffbook check): `~/code/riffbook-check`. Clone from <remote> if missing. Public.``, as the last item of the `## Apps` list. Delete the repo afterwards with `gh repo delete riffbook-check`, the folder, and the line (`git -C ~/code/home checkout AGENTS.md`).

## Test it

```sh
pnpm test       # the Session engine, Job setup, the Flux and Azure Speech adapters and the app's wiring (Vitest)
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
    A["adapters: clock, Projects (and gh), app data,<br/>turn events, keys, speech, Jobs, issues, prototypes"]
    E --> A
  end
  subgraph renderer["renderer (src/renderer)"]
    P[panes]
  end
  W -- "forks (with the app-data folder); hands each end a MessagePort" --> host
  host -- "choose-folder" --> W
  W -- "folder-chosen" --> host
  W -. loads .-> renderer
  P -- "the owner's moves: typed-turn, pick-project, add-folder, new-project, …<br/>and voice: audio, mic, settings, deepgram-key, azure-key, hush, stop-turn, voice-mute" --> E
  A -- "WebSocket" --> F[Deepgram Flux]
  A -- "HTTPS, streamed PCM" --> Z[Azure AI Speech]
  A -- "speech-audio, speech-end, speech-cue, speech-stop" --> P
  P -- "speech-played" --> A
  E -- "view-model only" --> P
```

- **Main process** (`src/main`): opens the window, forks the agent host (telling it the app-data folder in `RIFFBOOK_APP_DATA`, where Sessions and the owner's keys live), shows the "Add folder…" dialog when the agent host asks for one, and joins the agent host to the renderer with a `MessageChannelMain`, a fresh one on each page load. The names the port travels under are in `src/shared/ports.ts`, shared by all three processes and the preload.
- **Agent host** (`src/agent-host`): owns the Session engine. `renderer-link.ts` is all the renderer can say to it (the owner's moves: `typed-turn`, `pick-project`, `add-folder`, `new-project` and the rest; and the voice front: mic `audio` frames, `mic`, `settings`, `deepgram-key`, `azure-key`, `hush`, `stop-turn`, `voice-mute` and `speech-played`) and all it says back (`view-model`, and the agent's voice as `speech-audio`, `speech-end`, `speech-cue` and `speech-stop`). `flux.ts` is speech-to-text: Deepgram Flux over a WebSocket. `azure-speech.ts` is text-to-speech: Azure AI Speech's REST endpoint, its PCM streamed to the renderer linked last, which plays it and says when each line has been heard (`speech-played`); when that renderer goes or a reload replaces it, the line under way counts as heard and a cue playing starts again on the new one; a cut line's heard part comes from the playback position. ElevenLabs is the documented swap: another adapter behind the same `Speech` interface. `world.ts` holds the real adapters and is the only reader of the clock, the environment, the network and the owner's keys. The adapters it builds read and write the disk: `app-data.ts` keeps Sessions in the app-data folder, `project-folders.ts` finds Projects, `new-project.ts` makes "New project…" with the owner's `gh` (found on their login shell's PATH) and `home-apps.ts` adds its pointer line to the `## Apps` list in `~/code/home/AGENTS.md`, `prototype-worktree.ts` makes and pushes a Session's prototype worktree, and `world.ts` itself reads the installed plugins list and keeps `keys.json`. `sdk-jobs.ts` is the Jobs adapter: each Job is one Agent SDK `query()` in streaming-input mode, whose `ask`, `drop`, `thinking`, `reply` (the Interviewer's) and `course` tools, and a background Job's `done`, (an in-process MCP server named `riff`) are its only way to reach the owner. The Conductor is a query too, with no Skill or plugins, whose only tools are `start_job`, `stop_job`, `switch_interviewer`, `pin`, `unpin` and `status`. `job-setup.ts` builds each Job's environment (with the `PATH` read from the login shell's output), plugin list and voice contract, and works out which `claude` binary a packaged Job runs. The SDK is kept out of the bundle and loaded from `node_modules`; in the packaged app, `world.ts` points each Job at the `claude` binary in `app.asar.unpacked`, since one inside `app.asar` cannot be run.
- **Session engine** (`src/engine`): every Session rule, behind `createSessionEngine(adapters, playbook)`. It starts the open Session's Interviewer and Conductor, keeps the question queue, and enforces that only the Job that asked a question can drop it. It holds the Conductor's rules: no routing while the owner is talking (between the turn events' StartOfTurn and EndOfTurn; a typed turn arrives whole), exactly one Interviewer, a pinned Interviewer switched only at the owner's word (with at most one queued suggestion per pin), no two running Jobs with the same purpose, and a Decision for each override. It reaches the world only through the adapters in `adapters.ts`; `fakes.ts` has a fake for each, including a `FakeClock`, and the tests drive the engine through its interface with them.
- **Renderer** (`src/renderer`): draws the view model, setting text as text, never HTML. It has no Node (`contextIsolation`, `sandbox`); its preload only forwards the port. It captures the mic (echo-cancelled, 16 kHz) and `mic-worklet.js` cuts it into 80 ms linear16 frames for the agent host. It plays the agent's voice (`speech-audio` PCM and the `speech-cue` tone), stops it at once on `speech-stop`, and says `speech-played` when a line has played to its end; Esc is Hush and Shift-Esc is Stop.
- **Prototypes** start in the Session engine too: a Job on a Skill of the Playbook's Prototype Step (`mattpocock-skills:prototype` in Discovery), background or Interviewer, gets a prototype from the `PrototypeRunner` adapter for its purpose, in the Session's Project; the prototype's build and runtime errors are sent to that Job as a turn, and it stops when the Job does. Once its dev server answers, the Web view opens from a rail to the widest column and lists it (its purpose and URL). So far the agent host's runner only makes the Session's prototype worktree with the owner's `git` (on their login shell's `PATH`): `~/code/worktrees/<app>/riffbook-<session>` on branch `riffbook/<session>`, from the Project's checked-out commit, reused after that, and pushed to the Project's `origin` with no PR (a failure is logged by the agent host). The sandboxed Vite dev server and the `WebContentsView` are not built yet, so the Web view stays a rail.
- **Voice out** lives in the Session engine too: one line per owner turn at the gap after it, never over the owner or after a silence, a line at a time; the thinking cue from the Interviewer's `thinking` call until its `reply`; barge-in on the first non-backchannel word, which keeps only the heard part of the line and marks it cut, and shows the lines waiting behind it without speaking them; Hush, Stop and the voice's Mute.
- **Turn-taking** lives in the Session engine: Flux's `EndOfTurn` starts the hold, new words or `StartOfTurn` cancel it, "go ahead" ends the turn at once and sends Flux `ForceEndTurn`. A finished spoken turn and a typed one take the same path from there: the first starts the open Session's Interviewer and the Conductor, later ones go to them. The mic is heard only while a Session is open and not Done; leaving a Session drops its unfinished spoken words.
