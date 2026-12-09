// The Conductor's rules, driven through the Session engine with a scripted Conductor and
// scripted Jobs (src/engine/fakes.ts).

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import type { AskedQuestion } from "./adapters";
import { createFakeAdapters } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import type { Screen } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const GRILLING = "mattpocock-skills:grilling";
const WAYFINDER = "stevieb-kit:wayfinder";
const PROTOTYPE = "mattpocock-skills:prototype";
const RESEARCH = "mattpocock-skills:research";

const PLANTS = "/Users/owner/code/plants";

/** The open Session's screen; fails the test if no Session is open. */
function session(engine: SessionEngine): Extract<Screen, { kind: "session" }> {
  const { screen } = engine.viewModel();
  if (screen.kind !== "session") throw new Error(`No Session is open: the ${screen.kind} screen shows.`);
  return screen;
}

/** A Session open in ~/code/plants, its first turn sent. */
function setUp() {
  const fakes = createFakeAdapters({ startAt: 1_000 });
  fakes.projects.listed = [PLANTS];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
  engine.pickProject(PLANTS);
  engine.newSession();
  engine.typedTurn("A tiny app that reminds me to water my plants");
  const conductor = () => fakes.jobs.conductor().calls;
  const interviewers = () => fakes.jobs.running().filter((job) => job.spec.interviewer);
  const agentLines = () =>
    session(engine)
      .interview.entries.filter((e) => e.speaker === "agent")
      .map((e) => e.text);
  const decisions = () => session(engine).work.decisions.map((d) => d.text);
  return { engine, fakes, conductor, interviewers, agentLines, decisions };
}

const question = (spoken: string): AskedQuestion => ({
  spoken,
  tag: "useful",
  recommended: "yes",
  longForm: `Why: ${spoken}`,
});

describe("the Discovery Playbook file", () => {
  it("starts on grilling, lets grill-with-docs, wayfinder and prototype interview, and routes Interview → Spec → Prototype → Tickets → Build", () => {
    expect(DISCOVERY.interviewers).toEqual([
      GRILLING,
      "mattpocock-skills:grill-with-docs",
      WAYFINDER,
      PROTOTYPE,
    ]);
    expect(DISCOVERY.route.map((step) => step.step)).toEqual([
      "Interview",
      "Spec",
      "Prototype",
      "Tickets",
      "Build",
    ]);
  });

  it("refuses a Playbook whose interviewer is not an allowed Skill", () => {
    expect(() => parsePlaybook({ ...discovery, interviewers: ["mattpocock-skills:triage"] })).toThrow(
      /not in `skills`/,
    );
  });
});

describe("the Conductor", () => {
  it("starts with the first turn beside the Interviewer, is told the Playbook, then each turn with where the Session stands", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("It is for me and my partner");

    expect(fakes.jobs.conductors).toHaveLength(1);
    const [playbook, first, second] = fakes.jobs.conductor().turns;
    expect(playbook).toContain("The Discovery Playbook.");
    expect(playbook).toContain(`Skills that may be Interviewer: ${DISCOVERY.interviewers.join(", ")}`);
    expect(first).toContain(`Interviewer: ${GRILLING}`);
    expect(first).toContain("The owner's turn: A tiny app that reminds me to water my plants");
    expect(second).toContain("The owner's turn: It is for me and my partner");
    expect(session(engine).work.activity.map((job) => job.role)).toEqual(["interviewer", "conductor"]);
  });

  it("never routes while the owner is talking: every routing call is refused until EndOfTurn", () => {
    const { fakes, conductor, interviewers } = setUp();

    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "Update", transcript: "maybe we should sketch" });
    expect(conductor().switchInterviewer({ skill: PROTOTYPE, line: "Sketching.", byOwner: false })).toEqual({
      ok: false,
      error: "The owner is still talking: route only at turn end.",
    });
    expect(
      conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false }),
    ).toMatchObject({ ok: false });
    expect(conductor().pin({ skill: null, line: "" })).toMatchObject({ ok: false });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(fakes.jobs.running()).toHaveLength(1);

    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "maybe we should sketch" });
    expect(conductor().switchInterviewer({ skill: PROTOTYPE, line: "Sketching.", byOwner: false })).toEqual({
      ok: true,
    });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([PROTOTYPE]);
  });

  it("keeps exactly one Interviewer: a switch closes the old one, drops its questions and opens the new one on the conversation so far", () => {
    const { engine, fakes, conductor, interviewers } = setUp();
    const grilling = fakes.jobs.started[0]!;
    grilling.calls.ask(question("Who waters them now?"));
    grilling.calls.ask(question("Indoor or outdoor?"));

    conductor().switchInterviewer({ skill: WAYFINDER, line: "Let's map this out.", byOwner: false });

    expect(grilling.closed).toBe(true);
    expect(interviewers()).toHaveLength(1);
    const wayfinder = interviewers()[0]!;
    expect(wayfinder.spec).toEqual({ skill: WAYFINDER, purpose: "interview the owner", interviewer: true });
    expect(wayfinder.turns[0]).toContain(`/${WAYFINDER} The conversation so far:`);
    expect(wayfinder.turns[0]).toContain("Owner: A tiny app that reminds me to water my plants");
    expect(session(engine).work.questions.queued).toEqual([]);
    expect(session(engine).work.interviewer).toEqual({ skill: WAYFINDER, pinned: false });
    expect(grilling.calls.ask(question("late")).id).toBeDefined();
    expect(session(engine).work.questions.queued).toEqual([]);
  });

  it("announces a new Interviewer in one line, said just before its first question", () => {
    const { engine, fakes, conductor, interviewers, agentLines } = setUp();
    conductor().switchInterviewer({
      skill: PROTOTYPE,
      line: "Switching to prototype; I'll sketch that.",
      byOwner: false,
    });
    interviewers()[0]!.calls.ask(question("Shall the first screen be a plant list?"));
    fakes.speech.finish(); // the line is heard, then the question is said
    expect(fakes.speech.spoken).toEqual([
      "Switching to prototype; I'll sketch that.",
      "Shall the first screen be a plant list?",
    ]);
    expect(agentLines()).toEqual([
      "Switching to prototype; I'll sketch that.",
      "Shall the first screen be a plant list?",
    ]);
    fakes.speech.finish();

    engine.typedTurn("yes");
    interviewers()[0]!.calls.ask(question("A watering button on each?"));
    expect(agentLines().slice(2)).toEqual(["A watering button on each?"]);
  });

  it("says a new Interviewer's line and first question at once, even when the old one already asked after the turn", () => {
    const { fakes, conductor, interviewers, agentLines } = setUp();
    interviewers()[0]!.calls.ask(question("Who waters them now?"));

    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Switching to prototype.", byOwner: false });
    interviewers()[0]!.calls.ask(question("Shall the first screen be a plant list?"));
    fakes.speech.finish();
    fakes.speech.finish();

    expect(agentLines()).toEqual([
      "Who waters them now?",
      "Switching to prototype.",
      "Shall the first screen be a plant list?",
    ]);
  });

  it("refuses a switch with no line to announce it", () => {
    const { conductor, interviewers, agentLines } = setUp();

    expect(conductor().switchInterviewer({ skill: WAYFINDER, line: "  ", byOwner: false })).toEqual({
      ok: false,
      error: "A new Interviewer needs its one line announcing it.",
    });
    expect(conductor().pin({ skill: WAYFINDER, line: "" })).toMatchObject({ ok: false });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(agentLines()).toEqual([]);
  });

  it("clears the stopped Interviewer's notice when a switch starts a new one", () => {
    const { engine, fakes, conductor } = setUp();
    fakes.jobs.started[0]!.calls.failed({ kind: "error", message: "boom" });
    expect(session(engine).interview.notice).not.toBeNull();

    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping it.", byOwner: false });

    expect(session(engine).interview.notice).toBeNull();
  });

  it("sends later turns to the new Interviewer, not the old one", () => {
    const { engine, fakes, conductor, interviewers } = setUp();
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping it.", byOwner: false });
    engine.typedTurn("Phone first");

    expect(fakes.jobs.started[0]!.turns).toEqual([
      `/${GRILLING} A tiny app that reminds me to water my plants`,
    ]);
    expect(interviewers()[0]!.turns.at(-1)).toBe("Phone first");
  });

  it("refuses an Interviewer the Playbook does not list as one", () => {
    const { conductor, interviewers } = setUp();

    expect(conductor().switchInterviewer({ skill: RESEARCH, line: "", byOwner: false })).toMatchObject({
      ok: false,
    });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
  });
});

describe("pins and the owner's overrides", () => {
  it("does not switch a pinned Interviewer, and records the pin as a Decision", () => {
    const { conductor, interviewers, decisions } = setUp();

    expect(conductor().pin({ skill: null, line: "" })).toEqual({ ok: true });
    expect(conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false })).toEqual({
      ok: false,
      error: `The owner pinned ${GRILLING}; it is not switched until they release it.`,
    });

    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(decisions()).toEqual(["Pin the Interviewer: grilling"]);
  });

  it("switches again once the owner releases the pin, recording the release", () => {
    const { engine, conductor, interviewers, decisions } = setUp();
    conductor().pin({ skill: null, line: "" });

    expect(conductor().unpin()).toEqual({ ok: true });
    expect(conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false })).toEqual({
      ok: true,
    });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([WAYFINDER]);
    expect(decisions()).toEqual(["Pin the Interviewer: grilling", "Release the pin on grilling"]);
    expect(session(engine).work.interviewer).toEqual({ skill: WAYFINDER, pinned: false });
  });

  it('pins a Skill the owner names ("stay in wayfinder"), switching to it first', () => {
    const { engine, conductor, interviewers, decisions } = setUp();

    conductor().pin({ skill: WAYFINDER, line: "Staying in wayfinder." });

    expect(interviewers().map((job) => job.spec.skill)).toEqual([WAYFINDER]);
    expect(session(engine).work.interviewer).toEqual({ skill: WAYFINDER, pinned: true });
    expect(decisions()).toEqual(["Pin the Interviewer: wayfinder"]);
  });

  it("lets the owner's own override switch a pinned Interviewer, recording it and releasing the pin", () => {
    const { engine, conductor, interviewers, decisions } = setUp();
    conductor().pin({ skill: null, line: "" });

    expect(
      conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping, as you asked.", byOwner: true }),
    ).toEqual({
      ok: true,
    });

    expect(interviewers().map((job) => job.spec.skill)).toEqual([WAYFINDER]);
    expect(decisions()).toEqual([
      "Pin the Interviewer: grilling",
      "Interviewer: wayfinder (pin on grilling released)",
    ]);
    expect(session(engine).work.interviewer).toEqual({ skill: WAYFINDER, pinned: false });
  });

  it("refuses a second pin on the pinned Interviewer, so Decisions lists it once", () => {
    const { conductor, decisions } = setUp();
    conductor().pin({ skill: null, line: "" });

    expect(conductor().pin({ skill: null, line: "" })).toEqual({
      ok: false,
      error: `${GRILLING} is already pinned.`,
    });
    expect(conductor().pin({ skill: GRILLING, line: "" })).toMatchObject({ ok: false });
    expect(decisions()).toEqual(["Pin the Interviewer: grilling"]);
  });

  it("keeps the Decisions with the Session: reopened, it lists them again", () => {
    const { engine, conductor, decisions } = setUp();
    conductor().pin({ skill: null, line: "" });

    engine.showProjectHome();
    engine.openSession("1");

    expect(decisions()).toEqual(["Pin the Interviewer: grilling"]);
  });

  it("opens a Session kept before Decisions were, with none", () => {
    const fakes = createFakeAdapters({ startAt: 1_000 });
    fakes.projects.listed = [PLANTS];
    fakes.appData.saveSession({
      id: "1",
      projectPath: PLANTS,
      state: "Talking",
      startedAt: 500,
      playbook: "Discovery",
      jobs: [],
      transcript: [],
    });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    engine.pickProject(PLANTS);
    engine.openSession("1");
    engine.typedTurn("hi");

    expect(session(engine).work.decisions).toEqual([]);
    expect(fakes.jobs.conductor().calls.pin({ skill: null, line: "" })).toEqual({ ok: true });
    expect(session(engine).work.decisions.map((d) => d.text)).toEqual(["Pin the Interviewer: grilling"]);
  });

  it("routes again in the next Session after the owner left one mid-turn", () => {
    const { engine, fakes } = setUp();
    fakes.turnEvents.emit({ type: "StartOfTurn" });

    engine.showProjectHome();
    engine.newSession();
    engine.typedTurn("A second idea");

    expect(
      fakes.jobs.conductor().calls.switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false }),
    ).toEqual({ ok: true });
  });

  it("records a Decision only for what the owner asked, not for the Conductor's own choices", () => {
    const { conductor, decisions } = setUp();

    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false });
    conductor().stopJob({ purpose: "research: sensors", byOwner: false });

    expect(decisions()).toEqual([]);
  });
});

describe("background Jobs", () => {
  it("starts one on an allowed Skill with its purpose, opened with the Skill, purpose and conversation, and feeds it later turns", () => {
    const { engine, fakes, conductor } = setUp();

    expect(
      conductor().startJob({ skill: RESEARCH, purpose: "research: soil sensors", byOwner: false }),
    ).toEqual({
      ok: true,
    });
    engine.typedTurn("Outdoor pots too");

    const research = fakes.jobs.started[1]!;
    expect(research.spec).toEqual({ skill: RESEARCH, purpose: "research: soil sensors", interviewer: false });
    expect(research.turns[0]).toContain(`/${RESEARCH} research: soil sensors`);
    expect(research.turns.at(-1)).toBe("Outdoor pots too");
    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job).toMatchObject({ skill: RESEARCH, purpose: "research: soil sensors", status: "running" });
    expect(fakes.jobs.conductor().turns.at(-1)).toContain(
      `Background Jobs: ${RESEARCH} for "research: soil sensors"`,
    );
  });

  it("refuses a Job whose purpose duplicates a running one, however it is cased or punctuated", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "research: soil sensors", byOwner: false });

    expect(
      conductor().startJob({ skill: PROTOTYPE, purpose: "  Research:  soil SENSORS. ", byOwner: false }),
    ).toEqual({
      ok: false,
      error: `A Job for "research: soil sensors" is already running (${RESEARCH}).`,
    });
    expect(
      conductor().startJob({ skill: RESEARCH, purpose: "Research - soil sensors", byOwner: false }),
    ).toMatchObject({ ok: false });
    expect(fakes.jobs.running().filter((job) => !job.spec.interviewer)).toHaveLength(1);
  });

  it("refuses a purpose with no words in it", () => {
    const { fakes, conductor } = setUp();

    expect(conductor().startJob({ skill: RESEARCH, purpose: " ?! ", byOwner: false })).toEqual({
      ok: false,
      error: "A Job needs a stated purpose.",
    });
    expect(fakes.jobs.running().filter((job) => !job.spec.interviewer)).toEqual([]);
  });

  it("allows the purpose again once the first Job has stopped", () => {
    const { conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false });
    conductor().stopJob({ purpose: "research: sensors", byOwner: false });

    expect(conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false })).toEqual({
      ok: true,
    });
  });

  it("refuses a Skill the Playbook does not allow", () => {
    const { fakes, conductor } = setUp();

    expect(
      conductor().startJob({ skill: "mattpocock-skills:triage", purpose: "triage", byOwner: false }),
    ).toMatchObject({ ok: false });
    expect(fakes.jobs.started).toHaveLength(1);
  });

  it('stops one at the owner\'s word ("stop the research"): closed, its questions gone, shown in Activity and Decisions', () => {
    const { engine, fakes, conductor, decisions } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false });
    const research = fakes.jobs.started[1]!;
    research.calls.ask(question("Is a sensor in budget?"));

    expect(conductor().stopJob({ purpose: "Research: sensors", byOwner: true })).toEqual({ ok: true });

    expect(research.closed).toBe(true);
    expect(session(engine).work.questions.queued).toEqual([]);
    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job.status).toBe("stopped");
    expect(job.events).toEqual(["Started", "Stopped at the owner's word"]);
    expect(decisions()).toEqual(["Stop research: research: sensors"]);
  });

  it("never stops the Interviewer as a background Job", () => {
    const { fakes, conductor } = setUp();

    expect(conductor().stopJob({ purpose: "interview the owner", byOwner: true })).toMatchObject({
      ok: false,
    });
    expect(fakes.jobs.started[0]!.closed).toBe(false);
  });

  it("shows in Activity when a Job changes course because of something the owner said", () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false });

    fakes.jobs.started[1]!.calls.changedCourse("looking at outdoor sensors now that pots are outside");

    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job.events).toEqual([
      "Started",
      "Changed course: looking at outdoor sensors now that pots are outside",
    ]);
  });

  it("shows a failed background Job in Activity without telling the owner the Interviewer stopped", () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "research: sensors", byOwner: false });

    fakes.jobs.started[1]!.calls.failed({ kind: "error", message: "rate limited" });

    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job).toMatchObject({ status: "failed", events: ["Started", "Failed: rate limited"] });
    expect(session(engine).interview.notice).toBeNull();
    expect(fakes.jobs.started[0]!.closed).toBe(false);
  });

  it("starts a fresh Conductor on the next turn after one fails, and ignores the failed one's calls", () => {
    const { engine, fakes } = setUp();
    const first = fakes.jobs.conductor();
    first.calls.failed({ kind: "error", message: "the process exited" });

    expect(first.closed).toBe(true);
    expect(first.calls.startJob({ skill: RESEARCH, purpose: "research", byOwner: false })).toMatchObject({
      ok: false,
    });
    engine.typedTurn("still there?");
    expect(fakes.jobs.conductors).toHaveLength(2);
    expect(fakes.jobs.conductor().turns[0]).toContain("The Discovery Playbook.");
  });
});
