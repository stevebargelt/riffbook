# Prototype

A Riffbook prototype: a React app on Vite, written by the Session's prototype Job and shown in Riffbook's Web view. It lives on this Session's `riffbook/<session>` branch, which is pushed and never merged.

- `src/` is the app: start from `src/App.tsx`.
- `riffbook-plugin.js` is Riffbook's own and stays as it is. It tags each HTML element with where it is written (`data-rb-loc="src/App.tsx:12:7"`), sends build and runtime errors to the Job, and adds the pick overlay, with which the owner points at an element in Riffbook's pick mode.
- `pnpm install`, then `pnpm dev` runs it on its own, and `pnpm typecheck` watches its types, printing their errors as files change (Ctrl-C stops it).
