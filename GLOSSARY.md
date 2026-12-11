# Glossary

**Session**: one conversation about a single feature, bug or problem in one **Project**, or a new app's first version, kept as its transcript, and everything it produces. It can span several **sittings**, and is always **Talking**, **Building** or **Done**.

**Sitting**: one stretch of talking in a **Session**, from opening it to leaving it. A Session reopened while its **Spec** is open starts a new sitting.

**Talking**: a **Session** with the mic live and its **Jobs** running.

**Building**: a **Session** whose sitting has ended with **Tickets** released, waiting on the agent runner. Reopening it returns it to **Talking**.

**Done**: a **Session** whose **Spec** is closed, every Ticket built. A change after that is a new Session.

**Build tab**: a **Session**'s read-only list of its released **Tickets**, one **Build row** each, saying where the agent runner has got to: waiting, agent working, draft PR, in review, needs you (`needs-owner`), merged, or parked (`ready-for-human`, or closed as not planned). The Project home shows the same rows as "Building now".

**Project**: the one codebase a **Session** is about, either an existing app or a new one: an app listed in home's `AGENTS.md`, which the agent runner can build.
_Avoid_: workspace

**Skill**: a packaged way of working an agent can follow (grilling, wayfinder, triage, prototype), from the owner's installed plugins.

**Voiced skill**: a **Skill** the **Playbook** lets be **Interviewer**, run unchanged but made to write for the ear: its questions go to the **question queue** to be asked aloud, their long form to the **Work pane**.

**Question queue**: the questions waiting to be asked aloud in a **Session**, each short, tagged blocking, useful or nice-to-know, and owned by the **Job** that wrote it. Only that Job answers, rewrites or drops it. The one exception is the **Conductor**'s suggestion to switch away from a pinned **Interviewer**: Riffbook withdraws it, or drops it once the owner's next turn has answered it.

**Recommended answer**: the answer a question proposes, said last so that "yes" accepts it. A spoken yes settles a decision; it never approves an action that leaves the Mac.

**Playbook**: the Skills a **Session** may use, the one that starts as **Interviewer**, and the route of **Steps**, each naming the Skills that produce it. The **Conductor** chooses which Skill fits as it listens.

**Job**: a piece of work an agent does alongside the conversation in a **Session**, fed the transcript as it grows. Each has a stated purpose and runs one top-level **Skill**. It can add questions to the question queue.
_Avoid_: task

**Interviewer**: the **Job** running the Session's active **Voiced skill**; it writes the questions the owner hears. A Session has exactly one at a time.

**Conductor**: the part of a **Session** that starts and stops **Jobs** and chooses the **Interviewer**, following the **Playbook** and the owner's overrides. It is never the Interviewer.
_Avoid_: orchestrator, router

**Step**: one stage on a Playbook's route, such as Interview, Spec, Prototype, Tickets or Build.

**Spec**: what a **Session** decides should be built: one issue in the **Project**'s tracker, rewritten as the Session goes.

**Ticket**: one buildable slice of a **Spec**, filed under it as soon as it is settled. It is released to the agent runner once nothing in its area is still being prototyped, or when the owner releases it; one filed while its area's prototype runs is held until then.

**Interview pane**: the live transcript of a **Session**, both sides, with the controls for talking and typing.

**Work pane**: the tabs where a **Session**'s output takes shape, each opened by the **Skill** that needs it.
_Avoid_: agent pane

**Web view**: the pane that shows the running prototype. With two or more, a tab strip by each Job's purpose; it shows one at a time, switched only by the owner, by click or voice, and the others keep running. A prototype outlives the Jobs that work on it: it runs until the owner stops it or leaves the **Session**, and a later Job with its purpose works on it again.

**Pick mode**: while it is on, a click on an element in the **Web view**, a **Spec** section or a **Ticket** picks it, instead of acting, and ends pick mode.

**Paused**: a **sitting** in which the agent holds everything it would say, and the mic starts muted. The owner may unmute it to talk without resuming, and the **Jobs** keep working. _Avoid:_ muted, which is the mic alone.

**Chip**: what the owner picked in **pick mode**, shown above the text box and sent with their next turn, spoken or typed, to every **Job** and the **Conductor**. It stays on that turn in the transcript.
