# Riffbook

Talk an idea through by voice. An agent interviews you, picks the right skill as it listens, and a spec, tickets and an ever-sharper prototype take shape beside the conversation.

Planning: the issue labelled `wayfinder:map` and the v1 spec ([#21](https://github.com/stevebargelt/riffbook/issues/21)). Terms are as in [GLOSSARY.md](GLOSSARY.md).

## Run it

Needs Node 24 and pnpm (`corepack enable` installs the version `package.json` pins).

```sh
pnpm install
pnpm start      # builds into dist/ and opens the Session window
```

The window is layout A: the Interview pane at a fixed width, the Work pane, and the Web view as a thin rail. Type a turn in the box at the foot of the Interview pane (Enter sends, Shift-Enter adds a line). The first turn starts the Interviewer, a `grilling` Job: its questions fill the Questions tab (blocking, then useful, then nice-to-know), its text streams into the Activity tab, and with no voice yet the top question is shown in the transcript after each of your turns, one per turn.

Jobs run on your own `claude` login (any `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_PROFILE` is removed from their environment) and load stevieb-kit, mattpocock-skills and pstack from `~/.claude/plugins/installed_plugins.json`. With no login, the Interview pane asks you to run `claude auth login` in a terminal; Riffbook never signs you in itself. If the Interviewer's plugin (mattpocock-skills) is not installed, or a turn ends on any other error, the Interview pane says why the Interviewer stopped, and your next turn starts a fresh one.

**Talking.** Open **Voice settings** at the foot of the Interview pane and paste your Deepgram key once; it is saved in `keys.json` in Riffbook's app data folder (on macOS `~/Library/Application Support/riffbook`), readable only by you, never in the repo. The mic opens with the window (macOS asks for permission the first time; **Start mic** retries). Your words appear in grey under the transcript as you speak. The turn ends 1.5 s after Deepgram Flux hears its end, unless you carry on; saying "go ahead" ends it at once. **Mute** stops sending audio; **Hold to talk** sends it only while you hold the button or the `` ` `` key. The hold, the end-of-turn threshold and keyterms (Project names and domain words Flux should expect) are in Voice settings and apply at once.

### Check the Interviewer live

CI never runs the real Agent SDK. To check it, sign in (`claude auth status` shows you are), run `pnpm start`, type "A tiny app that reminds me to water my plants" and send it. Within about 20 seconds a question appears in the transcript and the Questions tab lists it with its tag, recommended answer and long form. Answer it; the next question appears after your turn.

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
    A["adapters: clock, turn events,<br/>speech, Jobs, issues, prototypes"]
    E --> A
  end
  subgraph renderer["renderer (src/renderer)"]
    P[panes]
  end
  W -- "forks; hands each end a MessagePort" --> host
  W -. loads .-> renderer
  P -- "typed-turn, audio, mic,<br/>settings, deepgram-key" --> E
  A -- "WebSocket" --> F[Deepgram Flux]
  E -- "view-model only" --> P
```

- **Main process** (`src/main`): opens the window, forks the agent host and joins it to the renderer with a `MessageChannelMain`, a fresh one on each page load. It starts the agent host with Electron's app data folder (`--user-data`), where the owner's keys live. The names the port travels under are in `src/shared/ports.ts`, shared by all three processes and the preload.
- **Agent host** (`src/agent-host`): owns the Session engine. `renderer-link.ts` is all the renderer can say to it (`typed-turn`, mic `audio` frames, `mic`, `settings`, `deepgram-key`) and all it says back (`view-model`). `flux.ts` is speech-to-text: Deepgram Flux over a WebSocket. `world.ts` holds the real adapters and is the only reader of the clock, the environment, the network and the owner's files. `sdk-jobs.ts` is the Jobs adapter: each Job is one Agent SDK `query()` in streaming-input mode, whose `ask`, `drop` and `reply` tools (an in-process MCP server named `riff`) are its only way to put questions to the owner. `job-setup.ts` builds each Job's environment, plugin list and voice contract. The SDK is kept out of the bundle and loaded from `node_modules`.
- **Session engine** (`src/engine`): every Session rule, behind `createSessionEngine(adapters)`. It starts the Interviewer, keeps the question queue, and enforces that only the Job that asked a question can drop it. It reaches the world only through the adapters in `adapters.ts`; `fakes.ts` has a fake for each, including a `FakeClock`, and the tests drive the engine through its interface with them.
- **Renderer** (`src/renderer`): draws the view model, setting text as text, never HTML. It has no Node (`contextIsolation`, `sandbox`); its preload only forwards the port. It captures the mic (echo-cancelled, 16 kHz) and `mic-worklet.js` cuts it into 80 ms linear16 frames for the agent host.
- **Turn-taking** lives in the Session engine: Flux's `EndOfTurn` starts the hold, new words or `StartOfTurn` cancel it, "go ahead" ends the turn at once and sends Flux `ForceEndTurn`. A finished spoken turn and a typed one take the same path from there: the first starts the Interviewer, later ones go to it.
