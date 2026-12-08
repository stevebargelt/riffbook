# Agent SDK inside Electron

Research for [#3](https://github.com/stevebargelt/riffbook/issues/3). Dated 2026-12-08. Checked against TypeScript Agent SDK `@anthropic-ai/claude-agent-sdk` 0.3.337 (npm, 2026-12-08) and Claude Code 2.1.339 on the owner's Mac.

## Recommendation

Yes, it works. Build it this way:

1. **TypeScript Agent SDK, one long-lived `query()` per Job.** Each Job (the Conductor too) is one `query()` in streaming-input mode: an async generator feeds it `SDKUserMessage`s, and the returned `Query` object is kept so it can be interrupted. Each `query()` runs its own `claude` subprocess. N Jobs means N subprocesses. [S1][S6]
2. **All Jobs live in one Electron `utilityProcess` (the "agent host"), not in the main process.** The agent host owns the SDK, the Job table and the subprocesses. It streams events to the renderer over a `MessagePort` and takes commands (start Job, push transcript, interrupt, stop) back the same way. The main process only creates windows and hands out ports. [S13][S14][S15]
3. **Auth: the owner's own `claude` subscription login, untouched.** The bundled, unmodified Claude Code binary reads the login that `claude auth login` already put in the macOS Keychain. Riffbook never builds a login screen and never reads or stores the token. It makes sure `ANTHROPIC_API_KEY` is absent from the subprocess `env`. This stays within Anthropic's terms only while Riffbook is the owner's personal tool. Shipping it to anyone else means switching to API keys (or each user signing in to the unmodified binary themselves). [S2][S3][S4]
4. **Plugins: load the three by path, not through user settings.** Use `settingSources: ["project"]` (the Project's `CLAUDE.md` and `.claude/`), `plugins: [stevieb-kit, mattpocock-skills, pstack]` resolved at startup from `~/.claude/plugins/installed_plugins.json`, and `skills:` set to the Playbook's allowed list. `settingSources: ["user"]` also works, but it loads all 11 enabled plugins (255 skills), the user hooks and the user `CLAUDE.md`. [S7][S8][E1][E2]
5. **Start a Skill by sending `/<plugin>:<skill> <context>` as the Job's first message.** Dispatch by name works even for skills missing from the `skills` list. A Skill that calls another one (wayfinder calling grilling) loads it through the Skill tool into the same conversation. That is #8's "nested Skills run in the caller's Job", with nothing to build. [S7][S16]
6. **Feed the transcript with `shouldQuery: false` and steer with `priority`.** Live transcript chunks go in as user messages with `shouldQuery: false`: they are added to the context but start no model turn. The message at turn end starts the turn. A barge-in or change of mind is `priority: "now"` with `origin: { kind: "human" }`. A hard stop is `query.interrupt()`. [S9][S10]
7. **Render from the message stream.** Turn on `includePartialMessages` for token-level text and tool-input deltas from the Job's main thread. Background subagents report through `task_started` / `task_progress` / `task_notification` messages, which feed the Activity tab. Spend is capped with `maxBudgetUsd` and the subagent depth and concurrency env vars. [S11][S12]
8. **Packaging: keep the SDK and its platform binary out of the asar.** `asarUnpack` both `@anthropic-ai/claude-agent-sdk` and `@anthropic-ai/claude-agent-sdk-darwin-arm64`, and set `pathToClaudeCodeExecutable` to the unpacked binary if auto-resolution fails. Give the subprocess the owner's login-shell `PATH`, so the Bash tool finds `git`, `gh` and `node` when Riffbook is launched from Finder. [S5][S17][S18]

## Auth on a Claude subscription

**What works.** The SDK spawns the Claude Code binary, and that binary uses the normal credential order. The last fallback is "Subscription OAuth credentials from `/login`", stored in the macOS Keychain. Anything earlier in the order wins over the subscription: `CLAUDE_CODE_USE_BEDROCK`/`VERTEX`/`FOUNDRY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, or an `ANTHROPIC_PROFILE`. [S3] The doc says `apiKeyHelper`, `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` "apply to the CLI and the surfaces that wrap it, including ... the Agent SDK". [S3] Checked on this Mac: `claude -p --setting-sources user` reported `apiKeySource: "none"` and finished a turn, so it ran on the subscription login. [E1]

For a headless fallback, `claude setup-token` mints a one-year OAuth token for `CLAUDE_CODE_OAUTH_TOKEN`. It needs a Pro/Max/Ultra/Team/Enterprise plan, and it can't fetch claude.ai connectors. [S3]

**What the terms say.**

- "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods..." [S1][S5]
- "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications." Developers building products "should use API key authentication". Anthropic does not permit "third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users", nor to "collect, store, or intermediate Claude.ai credentials or session tokens". [S2]
- The same section does not stop "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". [S2]
- "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." [S2]
- Running Claude Code inside a product: "The Claude Code binary must not be modified", and no built-in sign-in method may be removed. [S2]

**Reading for Riffbook.** Riffbook is a local app for its owner alone (map #1). The owner signs in to the unmodified binary with his own subscription. Riffbook offers no login to anyone, routes nobody else's usage and never touches the token. That fits "ordinary, individual usage of ... the Agent SDK". It stops fitting once Riffbook is given to other people. Then they bring an API key, or each signs in to the unmodified binary themselves (the hosted-Claude-Code case in S2). This is a reading of the terms, not legal advice. The terms leave "ordinary" undefined. Many concurrent background Jobs will use up the plan's limits faster than one terminal session does, and that ties into the open "Spend" question on the map. If in doubt, Anthropic's contact is sales. [S2]

Rules for the code:

- Never read the Keychain, never copy the token, never build a sign-in UI. If the init message or the first result shows an auth failure, tell the owner to run `claude auth login` in a terminal.
- In TypeScript, `env` replaces the subprocess environment. Pass `{ ...cleanEnv }` with `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_PROFILE` deleted, so a stray key can't move billing to the Console without anyone noticing. [S6][S3]

## Loading the owner's plugins and skills

`settingSources` controls the filesystem settings: `"user"` loads `~/.claude/settings.json`, the user `CLAUDE.md`, rules, skills, commands and agents. `"project"` loads `<cwd>/.claude/` plus `CLAUDE.md` in `cwd` and its parents. `"local"` loads `settings.local.json` and `CLAUDE.local.md`. Leaving it out means all three. Some inputs load whatever the setting says: managed policy, `~/.claude.json`, auto memory, and claude.ai connectors (under a claude.ai login). [S8]

The plugins doc covers marketplace plugins: "download it first and provide the local directory path", and "If you installed a plugin via the CLI ... you can still use it in the SDK by providing its installation path. Check `~/.claude/plugins/` for CLI-installed plugins." The SDK doesn't expand `~`. A missing path is skipped without an error, so check `plugins` (and `plugin_errors`) in the init message. [S7]

Empirical (2026-12-08, Claude Code 2.1.339 on this Mac):

- **E1**: `--setting-sources user` loaded every enabled plugin: agent-skills, code-simplifier, vercel, mattpocock-skills, pstack, stevieb-kit, prd and the `cc-plugin-*` set. That came to 255 skills and 25 agents. User SessionStart hooks fired too. So `"user"` does pick up `enabledPlugins`, and more than Riffbook needs.
- **E2**: `--setting-sources ""` plus `--plugin-dir` for the three cache paths loaded only stevieb-kit, mattpocock-skills and pstack, plus the `cc-plugin-*` set. That set comes from outside user settings and loaded either way. 111 skills, including `mattpocock-skills:grilling`, `mattpocock-skills:wayfinder`, `mattpocock-skills:triage`, `mattpocock-skills:prototype` and `stevieb-kit:*`.
- Install paths are versioned (`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1`, `.../cursor-plugins/pstack/0.15.51`, `.../stevieb-kit/stevieb-kit/0.1.0`). Resolve them from `~/.claude/plugins/installed_plugins.json` at Job start, not hard-coded. TypeScript `reloadPlugins({ addPlugins })` can add a folder to a running Job. [S6][S7]

Then restrict what the model may pick with `skills: [...]`. Plugin skills are named `plugin:skill`. Unlisted skills are hidden from the model and the Skill tool rejects them, but `/<name>` dispatch still runs them. [S7] For the Playbook, set `skills` to its allowed Skills.

## Invoking a named Skill

- **Programmatic, deterministic**: "you dispatch a skill directly by sending `/<name>` in a prompt", and for plugins `/plugin-name:skill-name`. "Dispatch doesn't depend on the `skills` option." [S7] Arguments follow the name (`$ARGUMENTS`, `$0`... substitution). [S16] The init message lists what's available in `skills` and `slash_commands`. [S7]
- **Model-chosen**: with the Skill tool available (the default, or `"Skill"` in an explicit `tools` list), Claude invokes skills from their descriptions. [S7][S8]
- **Nesting**: a Skill invoked through the Skill tool loads its content into the current conversation. Skills with `context: fork` in frontmatter run in a forked subagent instead (background by default). [S16] Check the Playbook's Skills for `context: fork`: one with it would run outside the caller's thread, against #8's "nested Skills stay in their caller's Job".
- A `/name` that matches nothing still costs a model turn: it is sent as an ordinary message. Validate names against `slash_commands` first. [S7]

## Subagents

Claude spawns subagents with the `Agent` tool. They can be defined in code (`agents` option), on disk (`~/.claude/agents`, `.claude/agents`, plugin `agents/`), or come built in (`general-purpose`, and `fork` from 2.1.302). They run in the background by default (`status: "async_launched"`) and report in a later turn. [S12] They start with fresh context: their own prompt, the Agent tool's prompt string, project `CLAUDE.md` and tools. They don't get the parent's history. [S12]

Limits: `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` (default 3), `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` (at least 20), `maxBudgetUsd` per query. Turn forks off with `disallowedTools: ["Agent(fork)"]`. [S12]

For Riffbook: Jobs are separate `query()` calls that the Conductor manages (#8). Subagents are what a Skill inside a Job does on its own (research fan-out, for example). Don't model Jobs as subagents of the Conductor. Subagent token deltas are never streamed and subagents can't be fed the live transcript. A Job needs both.

## Interrupting mid-turn and feeding the transcript

- `interrupt()` "Only available in streaming input mode". The interrupted response ends with an `error_during_execution` result, the session stays open, and queued unread messages are delivered afterwards. [S9][S6]
- `SDKUserMessage` fields [S10]:
  - `shouldQuery: false`: "append the message to the transcript without triggering an assistant turn"; held and merged into the next message that triggers a turn. This fits #7's "Jobs act on the live transcript".
  - `priority: "next"` (default): read in the same turn once current tool calls finish. `"later"`: held until the turn ends. `"now"` with `origin: { kind: "human" }`: movable work (shell, subagents, MCP, WebFetch/WebSearch) goes to the background and Claude reads the message in the same turn. Otherwise the turn is interrupted.
- Checked live [E4]: with a `haiku` Job streaming partial messages after `/mattpocock-skills:grilling ...`, `interrupt()` resolved with `{ still_queued: [] }`. The `error_during_execution` result arrived 34 ms later, mid-thinking. The bundled 2.1.337 binary doesn't advertise `interrupt_receipt_v1` in `capabilities`, but it still returned a receipt.
- `abortController.abort()` or `close()` ends the whole query and its subprocess. Use them for "stop the prototype", not for a barge-in. [S6][S17]
- `stopTask(taskId)` stops one background task or subagent. [S6]

## Streaming to the UI

- `includePartialMessages: true` yields `stream_event` messages that wrap raw API events (`content_block_delta` with `text_delta` / `input_json_delta`, and so on). A complete `assistant` message follows each content block. A `result` ends each response. [S11]
- Stream events cover the main session only. "token-level deltas from subagents aren't forwarded." Subagent messages carry `parent_tool_use_id` and `agent_id`. [S11][S12]
- `task_started`, `task_progress` (one-line summaries with `agentProgressSummaries`), `task_updated`, `task_notification` and `background_tasks_changed` give Activity-tab data. `SDKRateLimitEvent` and `SDKAPIRetryMessage` cover rate limits and retries. [S6]
- Over the `MessagePort`, forward a slimmed view model (Job id, kind, text delta, tool name and input, task status), not raw events. The renderer must never get tool inputs it would render as HTML without escaping.

## Several concurrent sessions

"One agent session maps to one subprocess. Running N concurrent sessions takes N subprocesses, each with its own process tree and transcript file." Give each one a distinct `cwd` when needed. [S5] The hosting guide's starting point is 1 GiB RAM and 1 CPU per agent, with memory growing over a session [S5]. That figure is for containers. On the Mac, measure peak RSS per Job in the voice-loop spike (#12).

Latency for the live direct-question turn (#7): `startup()` spawns and initializes the subprocess ahead of time. Alpha `prewarm()` keeps a spare (about 230–260 MB) that `claim()` binds later. [S6] Keep one warm subprocess for the Interviewer and its direct-question turns.

Sessions persist as JSONL under `~/.claude/projects/` and can be resumed by `resume: sessionId` [S5]. That gives Riffbook crash recovery for a Job.

## Process placement and packaging

**Where the SDK runs.** Electron: "Under no circumstances should you block this process [main] and the UI thread with long-running operations." [S15] `utilityProcess` "runs in a Node.js environment ... use all of Node.js APIs", suits "untrusted services, CPU intensive tasks or crash prone components", and unlike `child_process.fork` can open a `MessagePort` channel to a renderer. [S13][S14] The SDK's own work is async I/O plus JSON parsing. The heavy work runs in the `claude` subprocesses, so the main process would work. The utility process still wins: a stuck or crashing agent host can't freeze the window, and the renderer gets a direct port.

Shape:

```
main process ── creates BrowserWindow, forks utilityProcess, passes a MessagePort pair
   ├─ renderer (UI) ◄──MessagePort──► agent host (utilityProcess, Node)
   │                                     ├─ Conductor query() ─► claude subprocess
   │                                     ├─ Interviewer query() ─► claude subprocess (kept warm)
   │                                     └─ background Job query() × N ─► claude subprocess each
```

Checked on this Mac [E3]: an Electron 45.6.1 `utilityProcess` (Node 24.23.0) imported the SDK, spawned the bundled `claude` 2.1.337 subprocess, completed the initialize handshake on the owner's subscription ("Claude Ultra", 333 commands) and posted the result back to main over `process.parentPort`. No Electron page says a utility process may call `child_process.spawn`, but it works.

**Packaging.**

- The darwin-arm64 `claude` binary is 412 MB unpacked (0.3.337). It dominates the app's size. [E3]
- The TypeScript SDK ships the native Claude Code binary as an optional dependency per platform (`@anthropic-ai/claude-agent-sdk-darwin-arm64`, ...). SDK 0.3.N bundles Claude Code 2.1.N, and "updating the SDK is how you update the CLI". [S6][S5] Installs that skip optional deps fail with `Native CLI binary for <platform>-<arch> not found`. [S17]
- Electron asar: "only `execFile` is supported to execute binaries inside ASAR archive." Use unpacked files (`--unpack`, electron-builder `asarUnpack`). [S18] Unpack the SDK and its darwin platform package. If the SDK resolves a path inside `app.asar`, point `pathToClaudeCodeExecutable` at the `app.asar.unpacked` copy. Don't let the bundler (Vite/webpack) inline the SDK: mark it external so `require.resolve` of the platform package still works. That last step is an inference from the Bun single-executable note, where `require.resolve` fails inside a virtual filesystem. [S6]
- The alternative is `pathToClaudeCodeExecutable` set to the owner's installed `claude`, which auto-updates. It drifts from the SDK version, and features need SDK and binary patch versions to match [S6]. Prefer the bundled binary and update with the SDK.
- `PATH`: an app launched from Finder doesn't inherit the shell's `PATH`, so the subprocess's Bash tool may miss `gh`, `git`, `node` and `pnpm`. Read the login shell's `PATH` once at startup and pass it in `env`. That is general macOS behaviour, not from Anthropic's docs. The troubleshooting page notes the same class of problem for processes "launched outside your shell". [S17]
- Debugging: a `stderr` callback in options captures the CLI's stderr. Nonzero exits reject the `for await` loop with `Claude Code process exited with code N`. [S17]

## Open items for the spikes

- Peak RSS per Job and how many Jobs the Mac holds (#12).
- Time to first token for a direct question on a `startup()`-warmed Interviewer (#12).
- Whether `shouldQuery: false` chunks every ~1.5 s keep prompt-cache hit rates acceptable over a long Session.
- Which Playbook Skills use `context: fork` (affects nesting under #8).

## Sources

- [S1] Agent SDK overview, https://code.claude.com/docs/en/agent-sdk/overview
- [S2] Legal and compliance (Authentication and credential use; Can customers offer Claude Code in their products?), https://code.claude.com/docs/en/legal-and-compliance
- [S3] Authentication (precedence, Keychain storage, `setup-token`), https://code.claude.com/docs/en/authentication
- [S4] Agent SDK quickstart (auth setup, bundled binary), https://code.claude.com/docs/en/agent-sdk/quickstart
- [S5] Hosting the Agent SDK (subprocess model, resources, transcripts), https://code.claude.com/docs/en/agent-sdk/hosting
- [S6] Agent SDK reference, TypeScript (`Query`, `Options`, `startup`/`prewarm`, `SDKMessage`, task messages), https://code.claude.com/docs/en/agent-sdk/typescript
- [S7] Extend agents with skills; Plugins in the SDK, https://code.claude.com/docs/en/agent-sdk/skills, https://code.claude.com/docs/en/agent-sdk/plugins
- [S8] Use Claude Code features in the SDK (`settingSources` table), https://code.claude.com/docs/en/agent-sdk/claude-code-features
- [S9] Send messages to a running agent (streaming input, interrupt), https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode
- [S10] TypeScript reference, `SDKUserMessage` (`shouldQuery`, `priority`, `origin`), https://code.claude.com/docs/en/agent-sdk/typescript#sdkusermessage
- [S11] Stream responses in real-time, https://code.claude.com/docs/en/agent-sdk/streaming-output
- [S12] Subagents in the SDK, https://code.claude.com/docs/en/agent-sdk/subagents
- [S13] Electron process model, the utility process, https://www.electronjs.org/docs/latest/tutorial/process-model
- [S14] Electron `utilityProcess` API, https://www.electronjs.org/docs/latest/api/utility-process
- [S15] Electron performance, "Blocking the main process", https://www.electronjs.org/docs/latest/tutorial/performance
- [S16] Claude Code skills (frontmatter, `context: fork`, arguments), https://code.claude.com/docs/en/skills
- [S17] Troubleshoot the Agent SDK (CLI not found, launch failures, stderr), https://code.claude.com/docs/en/agent-sdk/troubleshooting
- [S18] Electron ASAR archives (executing binaries, unpacked files), https://www.electronjs.org/docs/latest/tutorial/asar-archives
- [E1] Local check, 2026-12-08: `claude -p --setting-sources user --output-format stream-json --verbose` init message; Claude Code 2.1.339; `apiKeySource: "none"`.
- [E2] Local check, 2026-12-08: `claude -p --setting-sources "" --plugin-dir <3 cache paths>` init message.
- [E3] Local check, 2026-12-08: Electron 45.6.1 main → `utilityProcess.fork(host.mjs)`; host ran `query()` with a never-yielding input generator and read `initializationResult()` (no model call). SDK 0.3.337, bundled Claude Code 2.1.337, `account.apiProvider: "firstParty"`, subscription login.
- [E4] Local check, 2026-12-08: Node `query()` with `includePartialMessages`, model `haiku`, `settingSources: ["user","project"]`, first message `/mattpocock-skills:grilling ...`; `interrupt()` after 15 `stream_event`s; init `apiKeySource: "none"`, 12 plugins.
- npm `@anthropic-ai/claude-agent-sdk` metadata (version 0.3.337, platform optional dependencies, `node >=18.14.0`), `npm view`, 2026-12-08.
