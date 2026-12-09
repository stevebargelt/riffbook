# Riffbook: notes for agents

Read [README.md](README.md) (how to run, test, and how the processes fit), [GLOSSARY.md](GLOSSARY.md) (use its terms) and [docs/agents/coding-standards.md](docs/agents/coding-standards.md) before changing code. The v1 spec is issue #21.

## Checks

- **CI** runs `pnpm check` (typecheck, Prettier check, Vitest, build) in the `check` job of `.github/workflows/ci.yml`.
- **Pre-push check:** `pnpm check`. It must pass before every push.

## Tests

- The Session engine (`src/engine`) holds every Session rule, and its tests drive it through `createSessionEngine` with the fakes in `src/engine/fakes.ts`; never reach into its internals.
- `src/agent-host/flux.test.ts` tests the Deepgram Flux adapter through `fluxTurnEvents`, with a stand-in socket at the network boundary.
- `src/agent-host/azure-speech.test.ts` tests the Azure AI Speech adapter through `azureSpeech`, with a stand-in `fetch` at the network boundary.
- `src/agent-host/gh-issues.test.ts` tests the GitHub issue tracker (the Spec and Tickets, reading where a Ticket and its pull requests stand, and closing the Spec) through `ghIssueTracker`, with a stand-in `gh` at the process boundary.
- `src/agent-host/renderer-link.test.ts` tests the agent host's link to the renderer through `linkRenderer`, over a real `MessageChannel`.
- `src/agent-host/disk.test.ts` tests the real app data, the apps read from the home repo's `AGENTS.md` (`~/code/home/AGENTS.md`), "New project…" (the clone and its pointer line in that file's `## Apps` list, with a stand-in `gh`) and "Adopt repo…" (the GitHub remote, the pointer line in the same list and the Kit's installer, run through a stand-in) and a Session's prototype worktree (made with a real `git`, started from the prototype template and pushed to a bare `origin`) against a temporary folder.
- `src/agent-host/prototype-plugin.test.ts` tests the prototype template's Vite plugin (`src/prototype-template/riffbook-plugin.js`) through the hooks Vite calls, with a stand-in dev server and page; Vite is not installed in Riffbook.
- `src/main/prototype-server.test.ts` tests a prototype's dev server (its install, Vite, `tsc --watch`, the sandbox rules each runs under and what each prints) through `startPrototypeServer`, with a stand-in sandbox at the process boundary.
- `scripts/build.test.ts` builds the app and reads its wiring: the files the main process loads, the Session window's options, and the port handed from main process to agent host, preload and renderer, the app-data folder, the picker's apps from `~/code/home/AGENTS.md`, the "Adopt repo…" dialog and adopting (real `git`, a stand-in Kit installer), and "New project…" run through a stand-in `gh` on PATH (it runs each bundle against a stand-in `electron`), and the agent host's Interviewer and Conductor against a stand-in Agent SDK: the `query()` options each starts with (including the login shell's `PATH` and, run from inside a stand-in `app.asar`, the unpacked `claude` binary), the Interviewer's `ask`, `drop`, `course`, `spec`, `ticket`, `thinking` and `reply` tools (the Spec and Ticket filed through a stand-in `gh` on the owner's confirm), a background Job's `done` tool, each query's `skills`, and the Conductor's routing and `status` tools, a prototype Job's worktree made, started from the prototype template the build ships, and pushed through a stand-in `git` on the login shell's PATH, and its `prototype` folder handed to that Job, which alone may write, and only there, the agent host asking the main process for that prototype's dev server (and not for a Job stopped before its worktree is pushed) and passing its URL to the Web view and its errors to the Job, the main process running Vite and `tsc` through the sandbox's `srt` (a stand-in `node:child_process`), hidden from Riffbook's app-data folder and stopped when the agent host exits, and the voice keys: the main process sending the agent host the saved keys it decrypts (moving an old `keys.json` in) and saving, encrypted, those the agent host sends; the agent host taking the environment's over `~/.config/riffbook/.env`'s over saved ones, handing Jobs none of them and denying their file tools those folders, and the voice it streams to the renderer through a stand-in `fetch`. It also reads the Mac packaging config in `package.json` (`build`).
- `src/main/saved-keys.test.ts` tests the keys saved in Voice settings through `savedKeys`, against a temporary folder with a stand-in `safeStorage`: encrypted on disk, an earlier plain `keys.json` moved in and removed, and an encrypted file it cannot decrypt moved aside, never written over.
- `src/agent-host/env-file.test.ts` tests reading `~/.config/riffbook/.env` through `parseEnvFile`.
- `src/agent-host/job-setup.test.ts` tests what every Job starts with: its environment (no API key, auth token or profile, none of the voice keys, and the `PATH` read from between markers in the login shell's output), the `claude` binary a packaged Job runs (`app.asar.unpacked`, not `app.asar`), its plugins, the voice contract and the Conductor's prompt.
- The renderer's drawing, mic capture, the real sandbox and the real adapters against the real vendors have no automated tests; README's "Check the Interviewer live", "Check voice in live", "Check voice out live", "Check the prototype live" and "Check "Adopt repo…" live" (the real Kit installer) are the manual checks.

## Commits

Conventional Commits (`feat:`, `fix:`, `docs:`, `ci:`, `test:`, `chore:`), with a scope where it helps (`docs(glossary): …`). Reference the issue (`#<n>`) in the body.
