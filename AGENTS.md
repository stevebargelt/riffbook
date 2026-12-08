# Riffbook: notes for agents

Read [README.md](README.md) (how to run, test, and how the processes fit), [GLOSSARY.md](GLOSSARY.md) (use its terms) and [docs/agents/coding-standards.md](docs/agents/coding-standards.md) before changing code. The v1 spec is issue #21.

## Checks

- **CI** runs `pnpm check` (typecheck, Prettier check, Vitest, build) in the `check` job of `.github/workflows/ci.yml`.
- **Pre-push check:** `pnpm check`. It must pass before every push.

## Tests

- The Session engine (`src/engine`) is the only test seam. Drive it through `createSessionEngine` with the fakes in `src/engine/fakes.ts`; never reach into its internals.
- The Electron shell, the renderer and real adapters have no automated tests, except `scripts/build.test.ts`, which reads the wiring.

## Commits

Conventional Commits (`feat:`, `fix:`, `docs:`, `ci:`, `test:`, `chore:`), with a scope where it helps (`docs(glossary): …`). Reference the issue (`#<n>`) in the body.
