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

### Package it as a Mac app

On an Apple silicon Mac:

```sh
pnpm package    # builds, then writes release/mac-arm64/Riffbook.app (signed ad hoc)
```

Open `release/mac-arm64/Riffbook.app` from the Finder by double-clicking it. It is signed ad hoc and not notarized. A copy you built yourself opens without a warning. A copy you downloaded may be blocked: then choose System Settings → Privacy & Security → **Open Anyway**. The Agent SDK and its darwin-arm64 `claude` binary are unpacked beside `app.asar`, in `app.asar.unpacked`, and Jobs run that binary from there. An app opened from the Finder gets a bare `PATH`, so each Job gets the one your interactive login shell (`$SHELL -ilc`) sets, and `git`, `gh` and `node` work in it.

### Check the packaged app live

Run `pnpm package`, open `release/mac-arm64/Riffbook.app` from the Finder and do the Interviewer check below in it. Then check a Job's tools: `ps -E -o command= -p $(pgrep -f 'app.asar.unpacked/.*claude' | head -1) | tr ' ' '\n' | grep '^PATH='` prints the Job's `PATH`, which matches `zsh -ilc 'echo PATH=$PATH'`, and running `PATH=<that value> sh -c 'command -v git gh node'` prints all three.

### Check the Interviewer live

CI never runs the real Agent SDK. To check it, sign in (`claude auth status` shows you are), run `pnpm start`, type "A tiny app that reminds me to water my plants" and send it. Within about 20 seconds a question appears in the transcript and the Questions tab lists it with its tag, recommended answer and long form. Answer it; the next question appears after your turn.

## Test it

```sh
pnpm test       # the Session engine, Job setup and the app's wiring (Vitest)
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
  P -- "typed-turn" --> E
  E -- "view-model only" --> P
```

- **Main process** (`src/main`): opens the window, forks the agent host and joins it to the renderer with a `MessageChannelMain`, a fresh one on each page load. The names the port travels under are in `src/shared/ports.ts`, shared by all three processes and the preload.
- **Agent host** (`src/agent-host`): owns the Session engine. `renderer-link.ts` is all the renderer can say to it (`typed-turn`) and all it says back (`view-model`). `world.ts` holds the real adapters and is the only reader of the clock, the environment and the owner's files. `sdk-jobs.ts` is the Jobs adapter: each Job is one Agent SDK `query()` in streaming-input mode, whose `ask`, `drop` and `reply` tools (an in-process MCP server named `riff`) are its only way to put questions to the owner. `job-setup.ts` builds each Job's environment, plugin list and voice contract. The SDK is kept out of the bundle and loaded from `node_modules`; in the packaged app, `world.ts` points each Job at the `claude` binary in `app.asar.unpacked`, since one inside `app.asar` cannot be run.
- **Session engine** (`src/engine`): every Session rule, behind `createSessionEngine(adapters)`. It starts the Interviewer, keeps the question queue, and enforces that only the Job that asked a question can drop it. It reaches the world only through the adapters in `adapters.ts`; `fakes.ts` has a fake for each, including a `FakeClock`, and the tests drive the engine through its interface with them.
- **Renderer** (`src/renderer`): draws the view model, setting text as text, never HTML. It has no Node (`contextIsolation`, `sandbox`); its preload only forwards the port.
