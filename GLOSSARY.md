# Glossary

**Session**: one conversation about a single feature, bug or problem in one **Project**, kept as its transcript, and everything it produces.

**Project**: the one codebase a **Session** is about, either an existing app or a new one.
_Avoid_: workspace

**Skill**: a packaged way of working an agent can follow (grilling, wayfinder, triage, prototype), from the owner's installed plugins.

**Voiced skill**: a Skill adapted for a spoken interview: its questions asked aloud, short spoken answers expected.

**Playbook**: the Skills a **Session** may use, the one that starts as **Interviewer**, and the route of **Steps**, each naming the Skills that produce it. The **Conductor** chooses which Skill fits as it listens.

**Job**: a piece of work an agent does alongside the conversation in a **Session**, fed the transcript as it grows. Each has a stated purpose and runs one top-level **Skill**. It can add questions to the question queue.
_Avoid_: task

**Interviewer**: the **Job** running the Session's active **Voiced skill**; it writes the questions the owner hears. A Session has exactly one at a time.

**Conductor**: the part of a **Session** that starts and stops **Jobs** and chooses the **Interviewer**, following the **Playbook** and the owner's overrides. It is never the Interviewer.
_Avoid_: orchestrator, router

**Step**: one stage on a Playbook's route, such as Interview, Spec, Prototype, Tickets or Build.

**Spec**: what a **Session** decides should be built: one issue in the **Project**'s tracker, rewritten as the Session goes.

**Ticket**: one buildable slice of a **Spec**, filed under it as soon as it is settled. It is released to the agent runner once nothing in its area is still being prototyped.

**Interview pane**: the live transcript of a **Session**, both sides, with the controls for talking and typing.

**Work pane**: the tabs where a **Session**'s output takes shape, each opened by the **Skill** that needs it.
_Avoid_: agent pane

**Web view**: the pane that shows the running prototype.
