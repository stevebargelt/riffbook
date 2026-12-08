# Live prototype pane

Research for [#4](https://github.com/stevebargelt/riffbook/issues/4), part of the map [#1](https://github.com/stevebargelt/riffbook/issues/1). Current as of 2026-12-08 (latest stable Electron is 45.6.2, released 2026-12-08 [R1]).

**Question.** How should Riffbook run and show a prototype that an agent edits while the owner talks? Compare a hot-reloading dev server in an Electron view, a static build per change, and a sandboxed runtime (WebContainers or a container) on three things: time from edit to visible change, isolation from the app and the Mac, and how the agent learns about errors. Also: how the owner points at an element and says "this".

## Recommendation

Run each prototype as a **Vite dev server** that Electron's main process spawns as a child process, **wrapped in a macOS Seatbelt sandbox** through `@anthropic-ai/sandbox-runtime`. Show it in a **`WebContentsView`** with `sandbox` and `contextIsolation` on, no preload, and its own session `partition`. Riffbook owns the prototype template, which ships a small **Riffbook Vite plugin** that does three jobs:

1. **Tags every JSX element at compile time** with its source location (`data-rb-loc="src/App.tsx:42:7"`), the approach Lovable uses for Visual Edits. This does not depend on React internals, which React 19 changed.
2. **Injects a picker overlay.** In "point" mode a click captures the element's location, a CSS selector, a trimmed `outerHTML` and its bounds, and sends them to the dev server with `import.meta.hot.send`.
3. **Forwards errors** (Vite transform errors, runtime `error` and `unhandledrejection`, failed HMR updates) over the same HMR channel.

The main process passes picks and errors to the agent. It also listens to `console-message`, `render-process-gone` and `did-fail-load` on the view's `webContents`, runs `tsc --noEmit --watch` beside Vite (Vite does not type-check), and offers `capturePage()` as a screenshot tool.

Several prototype Jobs can run at once: each gets its own dev server on its own port, its own sandbox and its own view. The Web view shows one, with a tab per Job labelled by its purpose; see [Several prototype Jobs at once](#several-prototype-jobs-at-once).

Rejected: a static build per change (slower, and a full reload loses state) and WebContainers (no isolation gain over Seatbelt on a single-user Mac, plus cross-origin isolation headers and licensing). Revisit a container or cloud sandbox when the map's "Cloud hosting" item comes up; Vercel's v0 already runs a Vite dev server in a per-chat VM [R14].

## Options compared

| | Vite dev server + HMR in `WebContentsView` | Static build per change | WebContainers in a view |
|---|---|---|---|
| Edit to visible | HMR swaps only the edited module, "without a full page reload or waiting for a rebuild" [R7]. Usually well under a second on a small prototype (not measured here). React state survives. | A full `vite build` and a reload on every change. Seconds per change on a small app (not measured here), and in-page state is lost. | HMR inside the browser, after an in-browser `npm install` on first boot. Similar to Vite once it is warm. |
| Isolation from the Mac | The dev server is Node running with the owner's rights unless it is wrapped. Seatbelt via `sandbox-runtime` limits writes to the prototype folder and network to a domain allow-list [R12]. The page itself is sandboxed by Chromium [R4]. | The page is the same as in the dev-server option. The build step still runs Node, so it needs the same wrapper. | Strongest. Node runs inside the browser sandbox, with no host process. |
| Errors to the agent | Rich: the Vite server log, the `vite:error` client event [R6], `console-message` and `render-process-gone` [R5], CDP through `webContents.debugger` [R10], and `tsc --watch`. | Build errors on stdout. Runtime errors only after a reload. | Through the WebContainer API's process output and the preview's console. Less direct from Electron's main process. |
| Cost and risk | None beyond Vite. | None. | Needs SharedArrayBuffer and cross-origin isolation [R9]. Commercial production use needs a license, but prototypes do not [R8]. Riffbook is personal; a commercial Riffbook would need a license. |

### The Electron view

- **Use `WebContentsView`.** `BrowserView` is deprecated since Electron 29 and replaced by `WebContentsView` [R2]. The main process creates and positions the view with `setBounds()` inside a `BaseWindow` [R3]. The renderer must tell the main process where the pane sits; Electron's guide warns that aligning views with DOM content "requires coordination between the Main and Renderer processes" [R3b].
- **Not `<webview>`.** Electron's guide says "We do not recommend you to use WebViews", because it "undergoes dramatic architectural changes" and may not remain available [R3b].
- **Not an `<iframe>` in the app renderer.** That works, but the prototype would then share the app renderer's process and crash domain. `WebContentsView` gets its own `webContents`, with its own events, `capturePage`, `debugger` and `inspectElement` [R5].
- **Security settings for the view** [R4][R4b]: `sandbox: true` (the default since Electron 20), `contextIsolation: true` (the default), `nodeIntegration: false` (the default), and a non-persistent `partition` such as `rb-proto-<session>` so cookies and storage never mix with the app's. Add a `will-navigate` handler that allows only the dev server's origin, a `setWindowOpenHandler` that denies new windows (or opens them in the OS browser), and a `setPermissionRequestHandler` that denies by default. Electron otherwise "will automatically approve all permission requests".
- **Vite settings.** Bind to `127.0.0.1` on a random port. Leave `server.cors` and `server.allowedHosts` at their localhost-only defaults; the docs warn that setting either to `true` exposes the server to any website [R11].

### How the agent learns about errors

Use several channels, because no single one catches everything:

1. **Transform and syntax errors.** Vite logs them and sends them to the client, where they fire `vite:error` [R6]. The Riffbook plugin forwards the payload back to the server with `import.meta.hot.send` [R6]. The dev server's stdout and stderr are also captured by the main process.
2. **Type errors.** "Vite only performs transpilation on `.ts` files and does NOT perform type checking"; the docs recommend `tsc --noEmit --watch` in a separate process [R13]. Riffbook runs it and parses its output.
3. **Runtime errors.** The plugin's client adds `error` and `unhandledrejection` listeners. The main process also gets `console-message` (use the `details` object; the positional parameters are deprecated), `render-process-gone` and `did-fail-load` [R5]. For more detail, `webContents.debugger.attach()` exposes the Chrome DevTools Protocol (`Runtime.exceptionThrown`, `Log.entryAdded`) [R10].
4. **"Does it look right?"** `capturePage()` returns a `NativeImage` of the view [R5]. Offer it to the agent as a screenshot tool.

Hand these to the agent as a custom tool (for example `prototype_status` returning recent errors and a screenshot), and push new errors into the conversation as they arrive.

### Pointing at "this"

| Approach | How it maps DOM to source | Fit |
|---|---|---|
| **Compile-time tagging (recommended).** A Vite or Babel transform adds a location attribute to every JSX element. | Lovable's Visual Edits gives "each JSX component generated by our AI … a unique, stable ID through our custom Vite plugin" and traces a click "back to the exact JSX responsible" [R15]. The `lovable-tagger` package adds `data-component-id` attributes [R16]. | Works on any React version, is deterministic, and is cheap. Riffbook owns the template, so it owns the plugin. |
| **React fiber debug info.** For example LocatorJS, or `vite-plugin-react-click-to-component`. | React 19 removed `__source` and `_debugSource` from elements and fibers (React PR #28265); DevTools now derives source lazily from component stacks (PR #28351) [R17]. Tools read `fiber._debugSource ?? fiber._debugInfo` and add their own source data for React 19 [R18]. | Depends on React internals, which "will break between any release" (maintainer reply, React issue #29092 [R17]). |
| **react-grab (MIT).** | Copies the element and its component stack with source locations, e.g. `in LoginForm (at components/login-form.tsx:46:19)`. It has a `react-grab/primitives` entry for a custom UI [R19]. | A fast way to start, and its output format is already agent-shaped. It is still a dependency on a third-party tool's internals. |
| **Electron `inspectElement(x, y)`.** | Opens DevTools on that element [R5]. | A tool for the owner, not a source location for the agent. |

What a pick sends to the agent: the source location (`file:line:col`), the component name if known, a stable CSS selector (for follow-up `executeJavaScript` checks), a trimmed `outerHTML`, the bounding box, and optionally a `capturePage(rect)` crop [R5]. The voice transcript then resolves "this" to the most recent pick. The picker lives inside the prototype's own page, injected by the plugin, so the view needs no preload and no Node access. Picks reach the main process through the dev server's HMR channel and the plugin's server hook. Nothing crosses Electron IPC from the untrusted page.

## Several prototype Jobs at once

From Skill routing ([#8](https://github.com/stevebargelt/riffbook/issues/8)): background Jobs have no count limit, each has a stated purpose shown in Activity, and the Conductor won't start two Jobs with the same purpose. So two prototype Jobs can run together ("prototype: onboarding flow", "prototype: settings page"), and the Web view must say which one it shows.

**One stack per Job.** Each prototype Job gets its own prototype folder, its own Vite dev server in its own Seatbelt wrapper, its own `tsc --watch`, and its own `WebContentsView` with its own `partition` (`rb-proto-<session>-<job>`). Two Jobs never share a folder, so their edits and HMR updates cannot collide, and one prototype's crash cannot take down another.

- **Ports.** Riffbook picks a free port itself and starts Vite with `server.port` set to it and `server.strictPort: true`. By default Vite silently tries the next port when one is taken [R11], which would leave Riffbook guessing the URL; with `strictPort` it exits instead, and Riffbook retries with another port. Each Job's `will-navigate` allow-list is that one origin.
- **Views.** All the Jobs' views are child views of the one window [R3]. Only the shown one is visible; the others are hidden with `setVisible(false)` [R21] but keep running, so their errors and picks still flow to their own Job.
- **Errors and picks are tagged with the Job.** A Job's errors go to that Job's agent and to Activity under its purpose. A pick carries the Job, so "this" resolves against the prototype the owner clicked in, not whichever Job spoke last.
- **Cost.** Each running prototype costs a Node process for Vite, a Node process for `tsc --watch`, and a Chromium renderer process for its view (each `webContents` is its own renderer [R5]). Not measured here; a few at once should be fine on a developer Mac, but a dozen would not be free. When a prototype Job stops, Riffbook kills its server and `tsc`, and closes its view (`webContents.close()` [R5]). Its folder stays, so a later Job can restart it.

**Which one the Web view shows.** It follows the same rule as the Work pane ([#6](https://github.com/stevebargelt/riffbook/issues/6)): it moves on its own only when something new appears, and stays put once the owner has chosen.

- The first prototype to run opens the Web view and is shown.
- A newly started prototype Job is shown when its first page loads, unless the owner has picked a prototype in this Session; then it only appears as a new tab, noted in Activity.
- Edits to a hidden prototype never switch the view. A hidden prototype with a new error gets a marker on its tab.

**How the owner switches.** The Web view gets a tab strip once two prototypes run, one tab per prototype Job, labelled with its stated purpose. The owner clicks a tab, or says or types it ("show me the settings one"); the Conductor matches the words against running prototype Jobs' purposes and asks if two match. Switching the view is not a routing change, so unlike an Interviewer switch it happens at once, mid-turn included, and is not recorded as a Decision. A stopped Job's tab closes. Side-by-side comparison is out of v1.

## How others do it

- **Bolt.new** runs the project in StackBlitz WebContainers in the browser [R20]. Third-party write-ups say preview requests are served through a service worker; that detail is not confirmed in official docs.
- **v0** runs each chat in its own Vercel Sandbox VM with the dev server and the live Preview. This replaced an older browser-only preview that could not run server code [R14].
- **Lovable** runs persistent cloud dev servers (Vite) on Fly.io, uses compile-time JSX IDs for element selection, and applies edits through HMR [R15].

All three use a real dev server with HMR plus an element-to-source map. Riffbook can do the same locally, without the cloud tier.

## Not verified

- **Latency figures.** The edit-to-visible estimates in the table are not measured. A spike should time an agent edit through Vite HMR in a `WebContentsView`.
- **`@anthropic-ai/sandbox-runtime` as a library.** Claude Code's docs say the package can run on its own [R12], but its API and its behaviour wrapping a long-lived dev server (file watching, local port binding through `allowLocalBinding`) were not checked.
- **Lovable's runtime lookup** from ID to source is not documented [R15], and neither is the exact set of attributes `lovable-tagger` emits [R16].
- **WebContainers inside Electron.** The browser-support page covers Chromium browsers [R9]; Electron is not named.
- **Bolt's service worker** detail comes from secondary sources only.
- **Cost of several prototypes.** Memory and CPU for each Vite server, `tsc --watch` and view were not measured, nor whether a hidden `WebContentsView` is throttled.

## Sources

- [R1] Electron releases: https://releases.electronjs.org/
- [R2] Electron `BrowserView` (deprecated, history table): https://www.electronjs.org/docs/latest/api/browser-view
- [R3] Electron `WebContentsView`: https://www.electronjs.org/docs/latest/api/web-contents-view
- [R3b] Electron "Web Embeds": https://www.electronjs.org/docs/latest/tutorial/web-embeds
- [R4] Electron security checklist: https://www.electronjs.org/docs/latest/tutorial/security
- [R4b] Electron `WebPreferences`: https://www.electronjs.org/docs/latest/api/structures/web-preferences
- [R5] Electron `webContents`: https://www.electronjs.org/docs/latest/api/web-contents
- [R6] Vite HMR API: https://vite.dev/guide/api-hmr
- [R7] Vite "Why Vite": https://vite.dev/guide/why
- [R8] WebContainers enterprise and licensing: https://webcontainers.io/enterprise
- [R9] WebContainers browser support: https://webcontainers.io/guides/browser-support
- [R10] Electron `Debugger`: https://www.electronjs.org/docs/latest/api/debugger
- [R11] Vite server options: https://vite.dev/config/server-options
- [R12] Claude Code sandboxing: https://code.claude.com/docs/en/sandboxing (package: https://github.com/anthropics/sandbox-runtime)
- [R13] Vite features, TypeScript: https://vite.dev/guide/features
- [R14] v0 sandbox docs: https://v0.app/docs/sandbox
- [R15] Lovable, "Visual Edits" engineering post: https://lovable.dev/blog/visual-edits
- [R16] `lovable-tagger` on npm: https://npmjs.com/package/lovable-tagger
- [R17] React PR #28265, PR #28351, issue #29092: https://github.com/facebook/react/issues/29092 and https://github.com/facebook/react/pull/28351
- [R18] `vite-plugin-react-click-to-component`: https://github.com/ArnaudBarre/vite-plugin-react-click-to-component
- [R19] react-grab README: https://github.com/aidenybai/react-grab
- [R20] StackBlitz, "Introducing WebContainers": https://blog.stackblitz.com/posts/introducing-webcontainers/
- [R21] Electron `View` (`setVisible`): https://www.electronjs.org/docs/latest/api/view
- Vite JavaScript API (`createServer`, `server.ws`): https://vite.dev/guide/api-javascript
