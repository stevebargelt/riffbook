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

Each Session's record (Playbook, Jobs) and transcript are kept in Riffbook's app data, Electron's `userData` folder (`~/Library/Application Support/riffbook` on a Mac), under `projects/<the Project's path, URI-encoded>/<Session id>.json`, with the added folders in `added-folders.json`. Nothing is written inside a Project, so none of it is ever committed, and audio is never stored.

The Session window is layout A: the Interview pane at a fixed width, the Work pane, and the Web view as a thin rail. Type a turn in the box at the foot of the Interview pane (Enter sends, Shift-Enter adds a line) and it appears in the transcript, routed through the Session engine. Nothing answers yet: Jobs arrive with later tickets.

## Test it

```sh
pnpm test       # the Session engine and the app's wiring (Vitest)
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
    A["adapters: clock, Projects, app data,<br/>turn events, speech, Jobs, issues, prototypes"]
    E --> A
  end
  subgraph renderer["renderer (src/renderer)"]
    P[panes]
  end
  W -- "forks (with the app-data folder); hands each end a MessagePort" --> host
  host -- "choose-folder" --> W
  W -- "folder-chosen" --> host
  W -. loads .-> renderer
  P -- "the owner's moves: typed-turn, pick-project, add-folder, …" --> E
  E -- "view-model only" --> P
```

- **Main process** (`src/main`): opens the window, forks the agent host (telling it the app-data folder in `RIFFBOOK_APP_DATA`), shows the "Add folder…" dialog when the agent host asks for one, and joins the agent host to the renderer with a `MessageChannelMain`, a fresh one on each page load. The names the port travels under are in `src/shared/ports.ts`, shared by all three processes and the preload.
- **Agent host** (`src/agent-host`): owns the Session engine. `renderer-link.ts` is all the renderer can say to it (the owner's moves: `typed-turn`, `pick-project`, `add-folder` and the rest) and all it says back (`view-model`). `world.ts` holds the real adapters and is the only reader of the clock, the environment and the home folder; `app-data.ts` keeps Sessions on disk and `project-folders.ts` finds Projects.
- **Session engine** (`src/engine`): every Session rule, behind `createSessionEngine(adapters)`. It reaches the world only through the adapters in `adapters.ts`; `fakes.ts` has a fake for each, including a `FakeClock`, and the tests drive the engine through its interface with them.
- **Renderer** (`src/renderer`): draws the view model, setting text as text, never HTML. It has no Node (`contextIsolation`, `sandbox`); its preload only forwards the port.
