# Prior art: voice and spec-to-prototype tools

Researched 2026-12-08 for [riffbook#5](https://github.com/stevebargelt/riffbook/issues/5). Sources are the vendors' own docs and help centers, read on that date; these products change monthly, so re-check a claim before leaning on it.

Riffbook's loop, for comparison: a spoken interview, a Skill the agent chooses as it listens, a spec rewritten live, a prototype in the Web view, tickets filed as sub-issues, and a build on the owner's GitHub agent runner (see `GLOSSARY.md` and [riffbook#1](https://github.com/stevebargelt/riffbook/issues/1)).

## Summary

No tool surveyed runs the whole loop. The pieces exist separately:

| Piece of the loop | Who does it today | Gap against Riffbook |
|---|---|---|
| Live two-way voice | Claude voice mode, ChatGPT Live, Lovable Chats | Voice is cut off from the build: Claude has no voice in Code or Cowork; Lovable's voice Chats can't edit code |
| Voice into a builder | Lovable, Replit (dictation only) | Dictation: transcribe, review, send. No spoken questions back |
| Agent picks a Skill | Lovable Skills, Replit Skills | Chosen per typed request, not mid-conversation; no interviewer role |
| Interview that probes | Spec Kit `/clarify`, Outset (for research participants) | Typed (Spec Kit) or aimed at end users, not at the builder (Outset) |
| Plan before building | Lovable, Bolt, Replit plan modes; Kiro specs | A one-shot plan per change, approved by button; no living spec |
| Spec to tickets | Kiro `tasks.md`, Spec Kit tasks, ChatPRD's Linear agent | Tasks stay inside the tool, or need Linear and a team plan |
| Prototype beside the talk | v0, Lovable, Bolt, Replit; ChatPRD tabs | Typed prompts drive it; the prototype *is* the product, not a probe |
| Build off-box on a runner | v0 (branch per chat and PRs), Lovable (GitHub sync) | Builds stay in the vendor's agent, not the owner's runner |

### Borrow

1. **Voice can't approve anything.** Lovable: "Nothing you say out loud approves an action"; ChatGPT Live: "spoken approval isn't supported". Riffbook's actions that leave the Mac (filing a ticket, adding `ready-for-agent`, pushing) should need a click, or a confirmation shown on screen.
2. **Skills picked by description, with a manual override.** Lovable and Replit both load a Skill when its description matches, and offer `/` or a picker to force one; Lovable lets an admin turn off auto-use per Skill. This matches the Conductor plus a pinnable Interviewer ([riffbook#8](https://github.com/stevebargelt/riffbook/issues/8)). Write Skill descriptions as the routing signal.
3. **Spec Kit's `/clarify` as the shape of a Voiced skill.** One question at a time, never reveal the queue, a recommended answer first that the owner can accept with "yes", a cap per round, coverage scored over a fixed taxonomy (Clear/Partial/Missing), and every answer logged as `Q → A` and folded into the spec at once. That is close to a spoken interviewer already.
4. **A branch per Session, never a push to `main`.** v0 makes a working branch per chat on its first change and commits every change after; it "never pushes directly to `main`". Riffbook's never-merged prototype branch ([riffbook#9](https://github.com/stevebargelt/riffbook/issues/9)) is the same idea.
5. **Plan lives as a file in the repo.** Lovable saves the plan to `.lovable/plan.md`, then to a dated file once approved. Kiro keeps `requirements.md`, `design.md`, `tasks.md`. Riffbook's spec is an issue instead, but the Session should keep a dated record of what was settled.
6. **Dependency waves for tickets.** Kiro groups tasks into waves: sequential waves, concurrent tasks within one. Useful when deciding which sub-issues to release to the runner together.
7. **Transcript kept, audio dropped.** Claude deletes the recording and keeps the transcript; ChatGPT warns its transcripts "aren't verbatim". Keep the transcript as the record, and don't treat it as exact.
8. **Hands-free by default, push-to-talk for noise; barge-in stops the agent.** Claude: "simply start speaking again—Claude will stop and listen."

### Avoid

1. **Dictation dressed as voice.** Replit and Lovable's project chat transcribe into a text box for review; nothing is spoken back. Riffbook's value is the agent asking.
2. **Voice that can't reach the work.** Claude voice mode is unavailable in Code and Cowork; Lovable's voice Chats "do not edit project code" and hand off to a project. Riffbook's one-brain design ([riffbook#7](https://github.com/stevebargelt/riffbook/issues/7)) already avoids this; keep it that way.
3. **Mode toggles the owner has to drive.** Bolt and Lovable make you switch Plan/Build or press "Implement this plan"; Replit dropped its Plan toggle for "Replit recognizes when a request benefits from planning". Let the Conductor move between Steps, spoken and overridable.
4. **A plan that's thrown away after approval.** Bolt: "Implement your plan before you clear context." Riffbook's spec is rewritten live and outlives the build.
5. **The prototype as the product.** v0, Lovable, Bolt and Replit treat the generated app as the deliverable. Riffbook's prototype is a probe for the spec; real builds go to the runner.
6. **One synced branch and no existing repos.** Lovable syncs one branch at a time and "can't link a project to an existing repository". Riffbook must work in an existing Project's repo.
7. **Spec export by deeplink.** ChatPRD condenses a PRD and opens Lovable, v0 or Cursor with it; the spec and the build drift apart from then on.
8. **Multi-speaker voice is unsolved off the shelf.** ChatGPT Live "isn't optimized for" multi-speaker conversations. The two-person mode needs its own diarization work (ElevenLabs Scribe, which Lovable uses, does speaker diarization).

## Per-tool notes

### v0 (Vercel)

- Prompt to app, with a real-time preview and "rich UI feedback for all agent actions" ([docs](https://v0.app/docs)). Design Mode edits selected elements and writes them back to code as a new, revertible version ([design mode](https://v0.app/docs/design-mode)).
- Git: a working branch per chat (`v0/main-abc123`), created on the first code change and committed on every change after; PRs from v0; "v0 never pushes directly to `main`"; previews on Vercel Sandbox, "a lightweight virtual machine" ([FAQs](https://v0.app/docs/faqs)).
- No voice input and no planning feature in its docs.

### Lovable

- **Chat mode** discusses without a plan or code; **Plan mode** writes "a structured plan you can review, edit, and approve before any code is written", may ask clarifying questions first, and saves it to `.lovable/plan.md`, then a dated file in `.lovable/plan/` once approved; approval switches to Build mode ([plan mode](https://docs.lovable.dev/features/plan-mode)).
- **Voice:** dictation in the project prompt box (Option+V), which strips filler words, then you review and send ([project chat](https://docs.lovable.dev/features/projects/chat.md)). Live two-way voice calls exist only in workspace **Chats**, which share context and tools with typed messages, cap at 4 hours a day, and need an approval card for any project action: "Nothing you say out loud approves an action"; "A chat does not edit project code itself" ([Chats](https://docs.lovable.dev/features/chats.md)). Transcription is ElevenLabs Scribe, launched September 2025 ([ElevenLabs](https://elevenlabs.io/blog/lovable)).
- **Skills:** name, description, markdown instructions; "Lovable can apply that skill automatically" when a request matches the description; `/` to invoke by hand; admins can disable auto-use ([skills](https://docs.lovable.dev/features/skills.md)).
- **GitHub:** two-way sync on one branch at a time; connecting creates a new repo, it "can't link a project to an existing repository" ([GitHub](https://docs.lovable.dev/integrations/github.md)).

### Bolt

- **Plan Mode** discusses and plans without changing code, can read the database and search the web; an "Implement this plan" button "auto-switches to Build Mode"; "Implement your plan before you clear context or switch to unrelated work" ([plan mode](https://support.bolt.new/prompting/plan-mode.md)).
- Version history with rollback; GitHub integration described only loosely ([version history](https://support.bolt.new/reference/version-history-github.md)). No voice input in its help center.

### Replit Agent

- Plans on its own when a request needs it ("Replit recognizes when a request benefits from planning"), or on `/plan`; produces an ordered task list for review; checkpoints for rollback ([agent](https://docs.replit.com/replitai/agent)). "The **Plan** toggle is no longer used"; planning is billed even when it produces only a plan ([plan mode](https://docs.replit.com/features/agent/plan-mode.md)).
- **Voice Mode is dictation:** "Voice Mode turns your speech into text in the chat box"; "It does not read Agent's responses aloud"; 6-minute cap, stops after ~30 s of silence ([voice mode](https://docs.replit.com/features/agent/voice-mode.md)).
- **Skills** follow the Agent Skills spec (`SKILL.md` in `/.agents/skills`); the Agent reads only names and descriptions and loads a body when it "determines the skill is relevant"; a picker forces one ([skills](https://docs.replit.com/features/agent/skills.md)).

### ChatPRD

- AI PRD writer: templates (house style; "Auto" picks one), Projects that hold context, a document review that scores strategy, structure, clarity and completeness, and a configurable "Feedback style" for how frank critiques are ([llms-full.txt](https://www.chatprd.ai/llms-full.txt); [improving documents](https://www.chatprd.ai/docs/improving-documents)).
- Handoffs: a "Spec for AI Prototyping" template to paste into v0, Bolt, Lovable or Replit; deeplinks to Lovable, Cursor and v0; an MCP server for Claude Code ([included templates](https://www.chatprd.ai/docs/included-templates); [Lovable](https://www.chatprd.ai/docs/lovable-integration); [MCP](https://www.chatprd.ai/docs/mcp-model-context-protocol-integration)).
- Tickets: a Linear agent, team plans only, that "breaks the issue into actionable sub-issues, each with a clear title and done criteria" ([Linear](https://www.chatprd.ai/docs/linear-integration)).
- Prototypes and documents open "in its own tab next to the conversation", which is close to Riffbook's Work pane ([using the chat](https://www.chatprd.ai/docs/using-the-chat)).
- Voice: only a 2024 changelog teaser ("a preview of Slack and voice features"); the current docs describe no voice mode ([releases](https://www.chatprd.ai/blog-category/product-releases)).

### Claude voice mode

- Beta, all plans, mobile, desktop and web. Hands-free by default ("listens continuously and responds to natural pauses"), push-to-talk for noise; barge-in: "simply start speaking again—Claude will stop and listen". Uses connectors. Audio deleted, transcript kept. Counts against usage limits. **Not available in Claude Cowork or Claude Code** (dictation only there) ([support](https://support.claude.com/en/articles/11101966-use-voice-mode)).
- Implication: Riffbook can't borrow Claude's voice mode; it needs its own voice front around the Agent SDK, as [riffbook#7](https://github.com/stevebargelt/riffbook/issues/7) already decided.

### ChatGPT voice

- **Live** (default) listens and speaks at once, takes interruptions, uses search, memory, plugins and connected apps; "spoken approval isn't supported"; not optimized for multi-speaker; one voice conversation at a time; Plus gets 3 hours a day. Advanced and Standard retire 11 December 2026. Transcripts "aren't verbatim" ([voice mode FAQ](https://help.openai.com/en/articles/8400625-voice-mode-faqs)).
- No link from voice to Canvas or to a builder in the help center.

### Voice-first discovery and interview tools

- **Outset** (AI-moderated user research): builds a discussion guide from your objectives, probes with follow-ups (up to 10 per question in "Abyss mode"), flags low-effort answers live, mixes Likert and ranking items with conversational probing ([interviews](https://outset.ai/interviews)). Listen Labs and Strella sell the same category; their pages are marketing and weren't used for claims here. These interview *users* against a researcher's guide; none interviews the builder to make a spec. Borrow the guide-plus-probe-budget idea for a Voiced skill.
- **GitHub Spec Kit** (typed, but the closest interviewer): `/speckit-constitution`, `-specify`, `-plan`, `-tasks`, `-implement`, run "one at a time, reviewing each result" ([repo](https://github.com/github/spec-kit)). `/clarify` asks at most 5 questions, one at a time, "Never reveal future queued questions in advance", a recommended option first, short answers accepted with "yes", 10-category coverage taxonomy, answers logged under `## Clarifications` / `### Session YYYY-MM-DD` and written into the spec at once ([clarify.md](https://raw.githubusercontent.com/github/spec-kit/main/templates/commands/clarify.md)).
- **Kiro** (typed spec-driven IDE): `requirements.md` (or `bugfix.md`), `design.md`, `tasks.md`; review between phases (a "Quick Spec" skips the gates); tasks run in dependency waves, "Waves execute sequentially; tasks within a wave execute concurrently" ([specs](https://kiro.dev/docs/specs/)).

## Not found

- No product found that interviews the builder by voice and writes a spec as it goes. The search was vendor docs plus web search; a small or new tool could have been missed.
- ChatPRD voice and Listen Labs/Strella specifics: no first-party docs found.
