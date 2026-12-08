# Prior art: voice and spec-to-prototype tools

Research for [#5](https://github.com/stevebargelt/riffbook/issues/5). Dated 2026-12-08. Claims come from each vendor's own docs, help center, changelog or site as read on that date. These products change monthly; re-check a claim before a decision leans on it.

Riffbook's loop, for comparison: a spoken interview, a Skill the Conductor chooses as it listens, a Spec rewritten live, a prototype in the Web view, Tickets filed as sub-issues, and a build on the owner's GitHub Actions agent runner (`GLOSSARY.md`, [#1](https://github.com/stevebargelt/riffbook/issues/1)).

## Recommendation

**The gap is real.** No tool found runs voice interview → Skill routing → live Spec + Tickets + prototype. The pieces exist apart, in three groups that don't meet:

- **Live voice is cut off from the work.** Claude voice mode isn't available in Claude Code or Cowork. Lovable's voice calls happen only in Chats, which don't edit project code.
- **Builders take dictation, not interviews.** v0, Lovable, Bolt and Replit build from typed or dictated prompts.
- **Spec tools are typed.** Kiro, Spec Kit and ChatPRD write specs and tasks from typed chat.

The nearest wholes are Grok Build (formerly Cursor), where a voice agent hands work to the coding agent, and EpicPRD, which claims voice intake → PRD → Jira/Linear tickets. Grok Build doesn't interview and runs a second voice model. EpicPRD's claims are marketing only and unverified.

### Borrow

1. **Voice never approves an action that leaves the Mac.** Lovable: "Nothing you say out loud approves an action". ChatGPT Live: spoken approval isn't supported. Releasing a Ticket (`ready-for-agent`), pushing a branch or closing the Spec needs a click on screen.
2. **Skills picked by description, with a manual override.** Lovable and Replit read each Skill's description and load it when it fits. Both have `/` or a picker to force one, and Lovable lets an admin turn off auto-use per Skill. This is the Conductor plus a pinnable Interviewer. Write Skill descriptions as the routing signal.
3. **Spec Kit `/clarify` as the template for a Voiced skill.** It asks:
   - at most 5 questions, one at a time, and never reveals the queue;
   - with a recommended answer first that "yes" accepts;
   - only on gaps that materially affect the build, scored Clear/Partial/Missing over 10 categories.

   It writes each `Q → A` into the spec at once, and "done" ends the round. This is already almost a spoken interviewer.
4. **Probe budgets and silence tolerance from AI user-interview tools.**
   - Outset allows up to 10 follow-ups per question ("Abyss mode") and flags low-effort answers live.
   - Listen Labs lets you set "how deep it goes, question by question".
   - Maze's moderator is "comfortable with silence and won't rush to fill pauses".
   - Give each Voiced skill a probe budget per topic, and let the Conductor spend it.
5. **Point-and-speak on the Web view.** Three products already do part of this:
   - Grok Build's Design Mode: click an element or draw on the running app, then dictate the note. Notes batch as numbered pins and go to the agent as one message, each with element details and a cropped screenshot.
   - Figma Make: annotations batched into one prompt.
   - Lovable: select elements or comment on the preview.

   Riffbook should let the owner point at the prototype while talking. The Interviewer gets the element and the screenshot alongside the transcript.
6. **Branch per prototype, commit per change, preview per branch.**
   - v0 makes a working branch per chat, never pushes to `main`, and gives each branch a preview.
   - Figma Make's local-codebase mode commits every prompt that changes code.
   - Replit's checkpoints are git commits, and a rollback also restores the agent's conversation context.

   Tie a prototype checkpoint to its point in the transcript.
7. **Review the Spec with line comments, sent as one batch.** In Kiro's Spec Review, you comment on lines of a phase document and send them all as one revision request. In the Work pane's Spec tab, comments should queue for the Interviewer.
8. **Release Tickets in dependency waves (Kiro).** Waves run one after another; tasks within a wave run at once.
9. **Short spoken progress notes while background work runs.** Grok Build's coding agent "speaks short progress notes while it works". Kiro Crew's TTS skips code blocks, tool calls and long URLs. Riffbook's Jobs should report in a sentence and never read code aloud.

### Avoid

1. **A second voice brain.** Grok Build's voice chat runs on Grok Voice, and ChatGPT Live's turn-taking belongs to its own model. Both confirm [#7](https://github.com/stevebargelt/riffbook/issues/7): keep one Claude brain.
2. **Dictation dressed as voice.** Replit's Voice Mode "does not read Agent's responses aloud". Lovable's project chat and Claude Code's `/voice` are dictation too. Riffbook's value is the agent asking.
3. **Limits that kill a long monologue.** None of these products holds an open mic for long:
   - Replit stops after ~30 s of silence, with a 6-minute cap.
   - Claude Code tap mode stops after 60 s with no words, or 10 minutes total.
   - ChatGPT Live may answer during a long pause even after "Wait until I ask you to respond".
   - Claude's advice for false cut-offs is "Try pausing less".

   Riffbook's open mic has to tolerate thinking pauses, using the end-of-turn plan in [#2](https://github.com/stevebargelt/riffbook/issues/2).
4. **Fixed-script interviewing.** In NN/g's January 2026 study of two AI interviewers, the tools:
   - "follow the script, not the insight";
   - couldn't tell when a topic was done;
   - summarised without letting the participant confirm;
   - either interrupted or left long dead silences;
   - ran from 13 to 56 minutes.

   The Conductor switching Skills answers the first point. For the rest, read back what was settled and let the live Spec show it, keep "go ahead" as an explicit end-of-turn, and time-box each Step.
5. **Mode toggles the owner drives.** Bolt's "Implement this plan" button and Lovable's Build/Chat/Plan picker leave the switching to the owner. Replit dropped its Plan toggle. The Conductor moves between Steps; the owner overrides.
6. **A plan thrown away after the build.** Bolt says to "implement your plan before you clear context". The plan files in Lovable and Figma Make cover one change each. Riffbook's Spec outlives the build.
7. **The prototype as the product.** v0, Lovable, Bolt, Replit and Figma Make ship the generated app. Riffbook's prototype probes the Spec; the runner builds the real thing.
8. **New-repo-only or single-branch sync.** Lovable can't connect to an existing repository and syncs one branch at a time. Riffbook works in an existing Project's repo.
9. **A spec exported by deeplink and left to drift.** ChatPRD hands a condensed spec to Lovable, v0 or Cursor, and from then on the spec and the build go their own ways.

## Comparison

"Dictation" means speech → text box, no spoken reply. "—" means not found in the vendor's docs.

| Tool | Voice input | Interviews you / asks questions | Chooses method / Skill | Live spec doc | Prototype | Tickets / issues | Hands off to build | Local |
|---|---|---|---|---|---|---|---|---|
| **v0** (Vercel) | — | — | — | — | Yes: sandbox preview, Design mode | — | Own agent; branch per chat, PRs | No |
| **Lovable** | Dictation in projects; live calls only in Chats, which can't edit code | Plan mode asks clarifying questions; question cards with "Lovable's pick" | Skills by description; `/` override | Per-change `.lovable/plan.md` | Yes: preview toolbar (select, inline text, comments) | No (PRs only) | Own agent; 2-way sync, one branch, new repo only | No |
| **Bolt** | — | You ask in Plan Mode | — | Plan in chat only | Yes: Select tool | Via GitHub MCP connector | Own agent; auto-commit, branches; merge in GitHub | No |
| **Replit Agent** | Dictation (6 min cap) | Proposes plan and ordered task list | Skills by description; picker | Task list | Yes: Design Canvas mockups | — | Own agent; background tasks; checkpoints | No |
| **ChatPRD** | — | Chat: brainstorm, feedback | — | Yes: doc in a tab beside chat | — | Linear: create issues; Linear agent makes sub-issues (Team plan) | MCP to Claude Code, Cursor | No |
| **EpicPRD** (unverified) | Claims a real-time voice intake agent | Claims to interview stakeholders | — | Claims live PRD drafting | — | Jira epics/stories, Linear issues | Cursor, Codex Cloud | No |
| **Kiro** | CLI dictation, local whisper.cpp; Crew: dictation + local TTS | Quick Spec asks clarifying questions up front | Feature vs bug; requirements- vs design-first | `requirements.md` (EARS), `design.md`, `tasks.md`, review gates | — | `tasks.md`, not GitHub issues | Own agent; tasks in waves | Yes (IDE, CLI) |
| **GitHub Spec Kit** | — (typed) | `/clarify`: ≤5 questions, one at a time | Owner runs each command | `spec.md` with a Clarifications log | — | `tasks` | Owner's agent | Yes |
| **Figma Make** | — | Plan mode: "explore and clarify" (you add context) | — | Per-change `plan.md` | Yes: edit panel, batched annotations, local dev server | — | PRs (GitHub); local commit per prompt | Local-codebase mode |
| **Claude Design** | — | Asks clarifying questions | — | — | Yes: canvas, inline comments | — | Handoff bundle to Claude Code (`/design`) | No |
| **Grok Build** (formerly Cursor) | Live voice chat (Grok Voice) + dictation | No | — | — | Design Mode on the running app, with voice | — | Voice agent hands tasks to the coding agent | Desktop app |
| **Claude voice mode** | Live, hands-free or push-to-talk, barge-in | General chat | — | — | — | — | Not in Claude Code or Cowork | No |
| **Claude Code `/voice`** | Dictation (hold or tap) | — | — | — | — | — | Is the coding agent | CLI; audio to Anthropic |
| **ChatGPT Live** | Live, full duplex | General chat | — | Record mode → canvas notes (separate feature) | — | — | Desktop voice can start tasks and coordinate agents | No |
| **Outset / Listen Labs / Strella / Maze** | AI-moderated interviews (modes vary) | Yes: guide + follow-up probes | Fixed guide; per-question probe settings | Synthesis reports | — | — | — | No |
| **Wispr Flow / Superwhisper** | Dictation into any app | — | Superwhisper: per-mode prompts | — | — | — | — | Superwhisper offline models |

## Per tool

### v0 (Vercel)

- **Does:** prompt to app with a real-time preview; every action runs in an isolated sandbox ([docs](https://v0.app/docs), [agentic features](https://v0.app/docs/agentic-features)).
  - Design mode: select an element in the live preview and adjust it in a style panel or in words. Applying the change creates a new chat version ([design mode](https://v0.app/docs/design-mode)).
  - Restoring an old version adds a new latest version, so history stays linear (per a search summary of the [versions](https://v0.app/docs/versions) page; the page itself wasn't fetched).
  - GitHub: it makes a working branch from the base on the first change. Each working branch gets its own preview, and publishing opens or reuses a PR. "Once a GitHub repository is connected, it becomes the source of truth" ([GitHub](https://v0.app/docs/github)).
- **Falls short:** no voice, planning or question-asking in its docs. The app it generates is the deliverable, and it has no issues or tickets.
- **Borrow:** a branch and a preview per working line. Restore as a new version, never a rewind.

### Lovable

- **Modes:** Build, Chat and Plan, cycled with Option+P ([project chat](https://docs.lovable.dev/features/projects/chat.md)).
  - Plan mode "often asks clarifying questions" and writes `.lovable/plan.md`, moved to a dated file in `.lovable/plan/` on approval. Revisions are versioned with undo and redo ([plan mode](https://docs.lovable.dev/features/plan-mode)).
  - When Lovable needs direction it shows question cards with one option marked "Lovable's pick" ([project chat](https://docs.lovable.dev/features/projects/chat.md)).
- **Voice:**
  - The project prompt box has dictation (Option+V); it strips filler words, then you review and send ([project chat](https://docs.lovable.dev/features/projects/chat.md)).
  - Live two-way calls happen only in workspace Chats: "a live, two-way call inside a chat". "A chat does not edit project code directly"; it hands off to a project with an approval card, and "Nothing you say out loud approves an action" ([Chats](https://docs.lovable.dev/features/chats.md)).
- **Skills:** "Lovable reads the description of each skill and decides whether the skill is relevant", with `/name` to invoke one by hand. Admins can turn off automatic use per Skill ([skills](https://docs.lovable.dev/features/skills.md)).
- **Preview toolbar:** select elements, edit text inline, or comment, with Cmd-click or a drag box for several elements ([visual edits → preview toolbar](https://docs.lovable.dev/features/visual-edit)).
- **History:** revert to any response, or edit a past message to rewind to before it ([project chat](https://docs.lovable.dev/features/projects/chat.md)).
- **GitHub:** two-way sync on one branch at a time. It can't connect to an existing repository; the first connect "creates a new repository". It can open PRs; the docs don't mention issues ([GitHub](https://docs.lovable.dev/integrations/github.md)).
- **Falls short:** voice and building live in separate places. The plan covers one change, there are no tickets, and it can't work in an existing repo.
- **Borrow:** voice never approves; Skill routing by description; question cards with a recommended pick (Spec Kit does the same).
- **Avoid:** mode picker the owner drives; new-repo-only sync.

### Bolt (bolt.new)

- **Does:**
  - Plan Mode plans and answers questions without changing code, and can read the database. "Implement this plan" switches to Build Mode. The Select tool highlights an element to discuss in Plan Mode ([plan mode](https://support.bolt.new/best-practices/plan-mode)).
  - Version history with preview, bookmark and restore. A restore doesn't touch the database ([backups](https://support.bolt.new/managing-projects/rollback-backup.md)).
  - GitHub: commits automatically on each change that doesn't break the project, and pulls outside changes every 30 s. Branches are supported; merges happen by PR in GitHub ([git](https://support.bolt.new/integrations/git.md)).
- **Falls short:** no voice found in its help center. It doesn't interview: you ask, it answers. The plan lives in chat context and must be built "before you clear context".
- **Borrow:** restore that leaves the database alone, which is the right split for a prototype Job.
- **Avoid:** a plan that depends on chat context.

### Replit Agent

- **Planning:** Replit proposes a plan and "creates an ordered task list you can review and refine". The Plan toggle "is no longer used"; `/plan` is optional ([agent](https://docs.replit.com/replitai/agent), [plan](https://docs.replit.com/features/agent/plan-mode)).
- **Checkpoints:** taken automatically at milestones and stored as git commits. A rollback restores files, "Agent conversation context" and config (per a search summary of the [checkpoints](https://docs.replit.com/features/version-control/checkpoints-and-rollbacks) page; the page itself wasn't fetched).
- **Design Canvas:** for mockups before code ([agent](https://docs.replit.com/replitai/agent)).
- **Voice Mode is dictation:** it "transcribes what you say into the chat box"; "nothing is sent automatically". It has a 6-minute cap, stops after about 30 s of silence, and "does not read Agent's responses aloud" ([voice mode](https://docs.replit.com/features/agent/voice-mode.md)).
- **Skills:** Agent reads every Skill's name and description and loads a body only when relevant. Skills live in `/.agents/skills`, and a "Use a skill" picker forces one ([skills](https://docs.replit.com/features/agent/skills.md)).
- **Falls short:** dictation only; no Spec or tickets; builds in Replit's own agent.
- **Borrow:** checkpoints that also restore the conversation; Skill routing by description.
- **Avoid:** a 30 s silence stop.

### ChatPRD

- **Does:**
  - Writes PRDs from chat. Each document opens "in its own tab" beside the chat, with integrations toggled per chat ([using the chat](https://www.chatprd.ai/docs/using-the-chat)).
  - Its Linear connector creates issues from PRD action items (per a search summary of the [Linear connector](https://www.chatprd.ai/docs/linear-mcp-connector) page; the page itself wasn't fetched). Its Linear agent "breaks the issue into actionable sub-issues, each with a clear title and done criteria", on Team or Enterprise plans only ([Linear agent](https://www.chatprd.ai/docs/linear-integration)).
  - MCP server for Claude Code, Cursor and others ([MCP](https://www.chatprd.ai/product/mcp)).
- **Falls short:** no voice in the current docs. It doesn't interview by design. Tickets go to Linear, not GitHub, and there is no prototype of its own.
- **Borrow:** the spec as a tab next to the conversation (the Work pane's Spec tab); sub-issues with done criteria.
- **Avoid:** handoff by export.

### EpicPRD

- Its site could not be fetched; only page titles came back. Search snippets of epicprd.com and /features describe:
  - a "voice conversational agent" for stakeholder intake that drafts PRD sections during the conversation;
  - pushes to Jira (epics and stories) and Linear (projects and issues);
  - handoff to Cursor and Codex Cloud.
- **Unverified.** Treat it as a claim, not a finding. If true, it is the closest product to Riffbook's Interview → Spec → Tickets, but it has no prototype and targets teams, not one owner.

### Kiro

- **Specs:** `requirements.md` (EARS: "WHEN … THE SYSTEM SHALL …"), `design.md` and `tasks.md`, with approval gates between phases ([feature specs](https://kiro.dev/docs/specs/feature-specs/)).
  - Tasks run in dependency waves: "Waves execute sequentially; tasks within a wave execute concurrently" ([specs](https://kiro.dev/docs/specs/)).
  - Quick Spec asks clarifying questions up front, then generates all three files in one pass ([quick spec](https://kiro.dev/docs/specs/quick-spec/)).
  - Spec Review (CLI 2.18, 2026-08-12): line comments on a phase document, sent together as one revision request ([changelog](https://kiro.dev/changelog/cli/2-18/)).
- **Voice:** CLI dictation transcribes locally with whisper.cpp; it stops on Enter or after silence ([changelog](https://kiro.dev/changelog/cli/2-18/); search summary of [CLI voice](https://kiro.dev/docs/cli/voice/)). Kiro Crew adds local Piper TTS that skips code blocks and URLs. Its end-of-turn is ~1.5 s of silence, and stopping the turn stops TTS mid-word ([Crew voice](https://kiro.dev/docs/crew/chat/voice/)).
- **Falls short:**
  - typed spec work;
  - asks its questions in one batch, not an interview;
  - tasks stay in files, not GitHub issues;
  - no prototype.
- **Borrow:** dependency waves; line-comment review; TTS that skips code.
- **Avoid:** 1.5 s silence as end-of-turn for thinking aloud.

### GitHub Spec Kit

- **Commands:** `/speckit-constitution`, `-specify`, `-plan`, `-tasks` and `-implement`, run one at a time (from an earlier draft of this file; not re-checked for this version) ([repo](https://github.com/github/spec-kit)).
- **`/clarify`** ([clarify.md](https://raw.githubusercontent.com/github/spec-kit/main/templates/commands/clarify.md)):
  - asks at most 5 questions, one at a time, and doesn't reveal the queue;
  - puts a recommended option first; "yes" accepts it, and short answers must be 5 words or fewer;
  - scores coverage over 10 categories as Clear, Partial or Missing;
  - logs each answer under `## Clarifications` / `### Session YYYY-MM-DD` as `Q: … → A: …` and writes it into the spec at once;
  - "done" ends the round.
- **Falls short:** typed. The owner runs each command, and nothing picks the method.
- **Borrow:** almost all of `/clarify`, as the shape of a Voiced skill.

### GitHub Spark

- Deprecated. No new users or apps from 2026-08-04; existing apps could be exported until 2026-08-31. GitHub points builders to Copilot ([changelog](https://blog.github.com/changelog/2026-08-04-upcoming-deprecation-of-github-spark-on-github-com/)). Not a live comparison.

### Figma Make

- **Does:**
  - prompt to app, with an edit tool to "point to specific parts of the preview" and version history ([explore](https://help.figma.com/hc/en-us/articles/31304412302231-Explore-Figma-Make));
  - plan mode: "Explore and clarify", then a generated plan, then you click Build. The plan is a `plan.md` you can edit ([plan mode](https://help.figma.com/hc/en-us/articles/40830441709719-Use-plan-mode-in-Figma-Make));
  - local-codebase mode: runs your `dev` script in the background and shows the live local app, with an editing panel, annotations "submit[ted] together as one prompt", and parallel chats. Each code-changing prompt is a local commit; PRs go to GitHub ([local codebase](https://help.figma.com/hc/en-us/articles/40775535020695-Make-in-your-local-codebase)).
- **Falls short:** no voice in its docs. It doesn't interview, and it has no tickets.
- **Borrow:** a local dev server shown live (Riffbook's Vite-per-Job plan matches it); batched annotations; a commit per change.

### Claude Design (Anthropic Labs)

- **Does:** designs and interactive prototypes on a canvas beside the chat ([get started](https://support.claude.com/en/articles/14604416-get-started-with-claude-design)).
  - "Claude will also ask clarifying questions if it needs more information."
  - Inline comments on the canvas. "Doesn't have version history yet".
  - Handoff to Claude Code: `/design`, or "Send to local coding agent".
  - The standalone claude.ai/design closes 2026-12-14 and moves into Claude.
- **Falls short:** no voice, spec or tickets.
- **Borrow:** the canvas-beside-chat layout and comment-to-change.
- **Avoid:** no versions. A known issue: comments sometimes vanish before Claude reads them.

### Grok Build (formerly Cursor)

- **Name:** cursor.com docs now redirect to docs.grok.com, and the text calls the product Grok Build. Press reports date the rename to 2026-11-30 after SpaceX bought Cursor; that is secondary, not checked against a first-party post.
- **Voice chat** (changelog 2026-11-06) is a realtime call that "runs on Grok Voice". The voice agent "hands the work to the coding agent in that chat", which keeps its own model and "speaks short progress notes while it works" ([voice chat](https://docs.grok.com/build/agents-window/agent/voice-chat), [changelog](https://cursor.com/changelog/voice-chat)).
  - The call transcript lands in the chat.
  - A call hangs up after ~10 minutes of owner silence with no work running, and there's a daily call limit.
- **Design Mode:** click an element or draw on the running app; "Use voice input and drawing together". Notes go one at a time or batched as numbered pins, each with element details and a cropped screenshot ([design mode](https://docs.grok.com/build/agents-window/agent/design-mode)).
- **Falls short:** two brains (Grok Voice in front of the coding agent). It doesn't interview, and it has no spec or tickets.
- **Borrow:** point-and-speak on the running app; spoken progress notes; the transcript in the chat.
- **Avoid:** a separate voice model.

### Claude voice mode

- **Does:** beta on all plans, on mobile, desktop and web ([support](https://support.claude.com/en/articles/11101966-use-voice-mode)).
  - Hands-free mode "listens continuously and responds to natural pauses"; push-to-talk for noise.
  - "If Claude is going in the wrong direction, just start talking."
  - Uses the same models as text and connected tools. Counts toward usage limits.
  - Transcripts are saved to chat history; audio isn't kept unless you choose to share it.
  - "While dictation is available in Claude Cowork and Code, voice mode is not."
- **Falls short:** can't reach a codebase; a general chat with no method; for false cut-offs it advises "Try pausing less between thoughts".
- **Borrow:** hands-free by default, barge-in by talking, transcript kept and audio dropped.
- **Avoid:** relying on it; Riffbook needs its own voice front ([#2](https://github.com/stevebargelt/riffbook/issues/2), [#7](https://github.com/stevebargelt/riffbook/issues/7)).

### Claude Code `/voice`

- **Does:** dictation, hold (push-to-talk) or tap, with live transcription into the prompt. It adds the project name and git branch as recognition hints. In tap mode it auto-submits at ≥3 words, and stops after 60 s with no recognised words or 10 minutes total. Audio goes to Anthropic, and it needs a claude.ai sign-in ([voice dictation](https://code.claude.com/docs/en/voice-dictation)).
- **Falls short:** no spoken replies.
- **Borrow:** project and branch names as STT hints; a word threshold against stray sends.

### ChatGPT voice (Live, Advanced, Standard)

- **Modes:** Live (GPT-Live-1.1) is the default. Advanced and Standard retire 2026-12-11 ([ChatGPT Voice](https://help.openai.com/en/articles/20001274-chatgpt-voice)).
- **Turn-taking:** Live "can listen and speak at the same time". You can ask it "Wait until I ask you to respond", but "long pauses, background speech, or other sounds may still" make it reply.
- **Approvals and transcripts:** apps' approvals appear on screen, and spoken approval isn't supported. The transcript "isn't verbatim". It isn't built for several speakers.
- **Desktop:** voice in the desktop app can start tasks and coordinate agents.
- **Record mode** (macOS app) turns a recording into canvas notes, which can be made into a project plan (per a search summary of the [Record](https://help.openai.com/en/articles/11487532-chatgpt-record) help page; the page itself wasn't fetched).
- **Falls short:** its own model owns turn-taking; no method, spec or tickets.
- **Avoid:** trusting "wait" instructions to hold a long monologue.

### AI user-interview tools (Outset, Listen Labs, Strella, Maze; Wondering)

- **Outset:** an AI guide builder with "dynamic probing and advanced skipping logic". Abyss mode asks up to 10 follow-ups per question, and it flags low-quality answers live ([interviews](https://outset.ai/interviews)).
- **Listen Labs:** drafts "objectives, questions, and probing context" from a goal ([home](https://listenlabs.ai/)). The moderator "decides whether to probe", and you control depth "question by question" ([AI moderator](https://listenlabs.ai/features/ai-moderator)).
- **Strella:** "Probes deeper based on what people say", with the guide refined as it goes ([AI moderation](https://www.strella.io/ai-moderation)).
- **Maze:** instructions set per study or per question. The moderator asks for a specific recent example when someone generalises, and is "comfortable with silence" ([discussion instructions](https://help.maze.co/articles/4725806286-ai-moderator-discussion-instructions)).
- **Wondering:** wondering.com redirects to a domain broker as of 2026-12-08. Status unknown.
- **Independent evaluation** (NN/g, 2026-01-30; research, not a vendor): it tested Marvin and UserFlix with 10 participants ([NN/g](https://nngroup.com/articles/ai-interviewers/)).
  - The tools "follow the script, not the insight" and struggled to tell when a question was done.
  - UserFlix interrupted; Marvin left long pauses.
  - Summaries weren't confirmed with the participant.
  - Sessions ran 13–56 minutes.
  - It suggests a "ready" button. Verdict: not yet fit for semistructured discovery.
- **Falls short:** they interview *users* against a researcher's guide, not the builder towards a spec. Nothing is built.
- **Borrow:** per-topic probe budgets, "ask for a specific recent example", silence tolerance, and confirming summaries out loud.
- **Avoid:** a fixed script.

### Dictation tools (Wispr Flow, Superwhisper)

- **Wispr Flow** "types wherever your cursor is", including code editors and Cursor ([home](https://wisprflow.ai/)).
- **Superwhisper** works offline on Apple Silicon. Custom modes run a prompt over the transcript with a chosen LLM, and it lists Claude Code and Cursor as targets ([home](https://superwhisper.com/)).
- **Falls short:** one-way input.
- **Borrow:** the owner may already speak prompts this way. The Interview pane's typing box should accept pasted or dictated text the same as speech.

## Not found or unverified

- No product found that interviews the builder by voice while choosing the method and writing a spec, tickets and a prototype. The search covered vendor docs plus web search; a small or new tool could have been missed.
- EpicPRD's voice intake: marketing snippets only; the pages didn't render for fetch.
- v0, Bolt, Figma Make and ChatPRD: no voice input found in current docs.
- Replit: no point-and-edit element selector found in its docs.
- How Outset, Listen Labs and Strella handle turn-taking: not documented publicly. Outset's help center needs a login.
- The Cursor → Grok Build rename date and acquisition: press reports only.

## Sources

- v0: https://v0.app/docs · https://v0.app/docs/agentic-features · https://v0.app/docs/design-mode · https://v0.app/docs/versions · https://v0.app/docs/github
- Lovable: https://docs.lovable.dev/features/plan-mode · https://docs.lovable.dev/features/projects/chat.md · https://docs.lovable.dev/features/chats.md · https://docs.lovable.dev/features/skills.md · https://docs.lovable.dev/features/visual-edit · https://docs.lovable.dev/integrations/github.md
- Bolt: https://support.bolt.new/best-practices/plan-mode · https://support.bolt.new/managing-projects/rollback-backup.md · https://support.bolt.new/integrations/git.md
- Replit: https://docs.replit.com/replitai/agent · https://docs.replit.com/features/agent/plan-mode · https://docs.replit.com/features/agent/voice-mode.md · https://docs.replit.com/features/agent/skills.md · https://docs.replit.com/features/version-control/checkpoints-and-rollbacks
- ChatPRD: https://www.chatprd.ai/docs/using-the-chat · https://www.chatprd.ai/docs/linear-mcp-connector · https://www.chatprd.ai/docs/linear-integration · https://www.chatprd.ai/product/mcp
- EpicPRD (search snippets only): https://epicprd.com/ · https://epicprd.com/features
- Kiro: https://kiro.dev/docs/specs/ · https://kiro.dev/docs/specs/feature-specs/ · https://kiro.dev/docs/specs/quick-spec/ · https://kiro.dev/changelog/cli/2-18/ · https://kiro.dev/docs/cli/voice/ · https://kiro.dev/docs/crew/chat/voice/
- GitHub Spec Kit: https://github.com/github/spec-kit · https://raw.githubusercontent.com/github/spec-kit/main/templates/commands/clarify.md
- GitHub Spark: https://blog.github.com/changelog/2026-08-04-upcoming-deprecation-of-github-spark-on-github-com/
- Figma Make: https://help.figma.com/hc/en-us/articles/31304412302231-Explore-Figma-Make · https://help.figma.com/hc/en-us/articles/40830441709719-Use-plan-mode-in-Figma-Make · https://help.figma.com/hc/en-us/articles/40775535020695-Make-in-your-local-codebase
- Claude Design: https://support.claude.com/en/articles/14604416-get-started-with-claude-design
- Grok Build / Cursor: https://docs.grok.com/build/agents-window/agent/voice-chat · https://docs.grok.com/build/agents-window/agent/design-mode · https://cursor.com/changelog/voice-chat · rename (secondary): https://thenewstack.io/spacex-cursor-grok-build/
- Claude: https://support.claude.com/en/articles/11101966-use-voice-mode · https://code.claude.com/docs/en/voice-dictation
- ChatGPT: https://help.openai.com/en/articles/20001274-chatgpt-voice · https://help.openai.com/en/articles/11487532-chatgpt-record
- Interview tools: https://outset.ai/interviews · https://listenlabs.ai/ · https://listenlabs.ai/features/ai-moderator · https://www.strella.io/ai-moderation · https://help.maze.co/articles/4725806286-ai-moderator-discussion-instructions · https://nngroup.com/articles/ai-interviewers/
- Dictation: https://wisprflow.ai/ · https://superwhisper.com/
