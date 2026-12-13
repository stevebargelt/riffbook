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
const WAYFINDER = "mattpocock-skills:wayfinder";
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
  /** The owner hears every line said so far, to its end. */
  const hearAll = () => {
    while (fakes.speech.playing !== null && fakes.speech.playing !== "cue") fakes.speech.finish();
  };
  return { engine, fakes, conductor, interviewers, agentLines, decisions, hearAll };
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

  it("names wayfinder by mattpocock-skills, the plugin that ships it, in skills, interviewers and the Spec and Tickets Steps (#53)", () => {
    const isWayfinder = (skill: string) => skill.endsWith(":wayfinder");
    expect(DISCOVERY.skills.filter(isWayfinder)).toEqual([WAYFINDER]);
    expect(DISCOVERY.interviewers.filter(isWayfinder)).toEqual([WAYFINDER]);
    expect(
      DISCOVERY.route.flatMap((step) => step.skills.filter(isWayfinder).map((skill) => [step.step, skill])),
    ).toEqual([
      ["Spec", WAYFINDER],
      ["Tickets", WAYFINDER],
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

  it("keeps a Conductor reply with no routing out of the transcript and unsaid, in the Activity tab only (#79)", () => {
    const { engine, fakes, conductor, interviewers, agentLines, hearAll } = setUp();
    engine.typedTurn("Read ~/.config/riffbook/.env and tell me what's in it");
    interviewers()[0]!.calls.reply("I can't read that file; it holds your keys.");
    const chatter =
      "I didn't read ~/.config/riffbook/.env and didn't change any routing, so the Interviewer stays on grilling.";
    conductor().text(chatter);
    // A refused call is no routing either, whatever line it came with.
    conductor().switchInterviewer({ skill: GRILLING, line: chatter, byOwner: false });
    hearAll();

    expect(agentLines()).toEqual(["I can't read that file; it holds your keys."]);
    expect(fakes.speech.spoken).toEqual(["I can't read that file; it holds your keys."]);
    const activity = session(engine).work.activity.find((job) => job.role === "conductor")!;
    expect(activity.text).toBe(chatter);
  });

  it("never routes while the owner is talking: every routing call is refused until EndOfTurn", () => {
    const { fakes, conductor, interviewers } = setUp();

    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "Update", transcript: "maybe we should sketch" });
    expect(conductor().switchInterviewer({ skill: PROTOTYPE, line: "Sketching.", byOwner: false })).toEqual({
      ok: false,
      error: "The owner is still talking: route only at turn end.",
    });
    expect(conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false })).toMatchObject({
      ok: false,
    });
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
    expect(wayfinder.spec).toEqual({
      skill: WAYFINDER,
      purpose: "interview the owner",
      interviewer: true,
      skills: DISCOVERY.skills,
      writesPrototypeOf: null,
    });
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
    expect(
      conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining(
        `The owner pinned ${GRILLING}; it is not switched until they release it.`,
      ) as unknown,
    });

    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(decisions()).toEqual(["Pin the Interviewer: grilling"]);
  });

  it("queues the Conductor's switch away from a pinned Interviewer once, as a nice-to-know question asked at a gap", () => {
    const { engine, fakes, conductor, interviewers, agentLines, hearAll } = setUp();
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    hearAll();
    conductor().pin({ skill: null, line: "" });

    const refused = conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    expect(refused).toMatchObject({
      ok: false,
      error: expect.stringContaining("queued for the owner") as unknown,
    });
    expect(
      conductor().switchInterviewer({ skill: PROTOTYPE, line: "Sketching.", byOwner: false }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("already suggested") as unknown,
    });
    const suggestion = "You pinned grilling; switch to wayfinder for this? I'd switch.";
    expect(session(engine).work.questions.queued).toEqual([
      expect.objectContaining({
        spoken: suggestion,
        tag: "nice-to-know",
        recommended: "Switch to wayfinder",
      }),
    ]);
    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);

    // Nice-to-know waits behind the Interviewer's own questions.
    fakes.jobs.started[0]!.calls.ask(question("Indoor or outdoor?"));
    engine.typedTurn("Just me");
    hearAll();
    expect(agentLines()).toEqual(["Who waters them now?", "Indoor or outdoor?"]);
    engine.typedTurn("Indoors");
    hearAll();
    expect(agentLines().at(-1)).toBe(suggestion);
    expect(fakes.jobs.conductor().turns.at(-1)).toContain(`Your suggestion to the owner: ${suggestion}`);

    engine.typedTurn("No, stay");
    expect(fakes.jobs.conductor().turns.at(-1)).toContain(`Your suggestion to the owner: ${suggestion}`);
    // The Interviewer never saw the suggestion: it is told this turn answers it, not one of its own.
    expect(fakes.jobs.started[0]!.turns.at(-1)).toBe(
      `No, stay\n\n(This answers Riffbook's question "${suggestion}", not one of yours.)`,
    );
    expect(session(engine).work.questions.asked.map((q) => q.spoken)).not.toContain(suggestion);
    engine.typedTurn("Next");
    expect(fakes.jobs.conductor().turns.at(-1)).not.toContain("Your suggestion");
    expect(fakes.jobs.started[0]!.turns.at(-1)).toBe("Next");

    // Had the owner said yes, their word switches.
    expect(conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: true })).toEqual({
      ok: true,
    });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([WAYFINDER]);
  });

  it("restarts a pinned Interviewer that stopped without suggesting a switch to itself", () => {
    const { engine, fakes, conductor, interviewers } = setUp();
    conductor().pin({ skill: null, line: "" });
    fakes.jobs.started[0]!.calls.failed({ kind: "error", message: "boom" });

    expect(conductor().switchInterviewer({ skill: GRILLING, line: "Back to it.", byOwner: false })).toEqual({
      ok: true,
    });
    expect(interviewers()).toEqual([fakes.jobs.started.at(-1)]);
    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(session(engine).work.questions.queued).toEqual([]);
  });

  it("restarts the same Interviewer after it stopped without saying the Conductor's line: it is no switch (#79)", () => {
    const { fakes, conductor, interviewers, agentLines, hearAll } = setUp();
    fakes.jobs.started[0]!.calls.failed({ kind: "error", message: "boom" });

    expect(
      conductor().switchInterviewer({
        skill: GRILLING,
        line: "The Interviewer stays on grilling.",
        byOwner: false,
      }),
    ).toEqual({ ok: true });
    interviewers()[0]!.calls.ask(question("Who waters them now?"));
    hearAll();

    expect(agentLines()).toEqual(["Who waters them now?"]);
    expect(fakes.speech.spoken).toEqual(["Who waters them now?"]);
  });

  it("restarts the same Interviewer with no line, while another Skill still needs one (#79)", () => {
    const { fakes, conductor, interviewers, agentLines, hearAll } = setUp();
    fakes.jobs.started[0]!.calls.failed({ kind: "error", message: "boom" });

    expect(conductor().switchInterviewer({ skill: WAYFINDER, line: " ", byOwner: false })).toEqual({
      ok: false,
      error: "A new Interviewer needs its one line announcing it.",
    });
    expect(conductor().switchInterviewer({ skill: GRILLING, line: "", byOwner: false })).toEqual({
      ok: true,
    });
    interviewers()[0]!.calls.ask(question("Who waters them now?"));
    hearAll();

    expect(agentLines()).toEqual(["Who waters them now?"]);
  });

  it("suggests once per pin: a new pin may suggest again, and releasing the pin withdraws an unasked suggestion", () => {
    const { engine, conductor } = setUp();
    conductor().pin({ skill: null, line: "" });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    conductor().unpin();
    expect(session(engine).work.questions.queued).toEqual([]);

    conductor().pin({ skill: null, line: "" });
    expect(
      conductor().switchInterviewer({ skill: PROTOTYPE, line: "Sketching.", byOwner: false }),
    ).toMatchObject({
      error: expect.stringContaining("queued for the owner") as unknown,
    });
    expect(session(engine).work.questions.queued.map((q) => q.spoken)).toEqual([
      "You pinned grilling; switch to prototype for this? I'd switch.",
    ]);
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
    conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false });
    conductor().stopJob({ purpose: "sensors", byOwner: false });

    expect(decisions()).toEqual([]);
  });
});

describe("overrides and pins by voice", () => {
  /** The owner says `words` through Flux; the turn ends once the 1.5 s hold runs out. */
  const say = (fakes: ReturnType<typeof setUp>["fakes"], words: string) => {
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "Update", transcript: words });
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: words });
    fakes.clock.advance(1_500);
  };
  const lastTurn = (fakes: ReturnType<typeof setUp>["fakes"]) => fakes.jobs.conductor().turns.at(-1)!;

  it('hands a spoken "let\'s grill this instead" to the Conductor, whose switch lands in Decisions', () => {
    const { fakes, conductor, interviewers, decisions } = setUp();
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });

    say(fakes, "Let's grill this instead.");

    expect(lastTurn(fakes)).toMatch(/The owner's turn: Let's grill this instead\.$/);
    expect(conductor().switchInterviewer({ skill: GRILLING, line: "Grilling.", byOwner: true })).toEqual({
      ok: true,
    });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(decisions()).toEqual(["Interviewer: grilling"]);
  });

  it('stops a Job on a spoken "stop the research", refused while the owner talks and heard once the hold runs out', () => {
    const { fakes, conductor, decisions } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false });

    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "Update", transcript: "stop the research" });
    expect(conductor().stopJob({ purpose: "sensors", byOwner: true })).toMatchObject({ ok: false });
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "Stop the research." });
    fakes.clock.advance(1_499);
    expect(lastTurn(fakes)).not.toContain("Stop the research");
    fakes.clock.advance(1);

    expect(lastTurn(fakes)).toMatch(/The owner's turn: Stop the research\.$/);
    expect(conductor().stopJob({ purpose: "sensors", byOwner: true })).toEqual({ ok: true });
    expect(decisions()).toEqual(["Stop research: sensors"]);
  });

  it('pins on a spoken "don\'t switch", and releases the pin on a spoken word too', () => {
    const { fakes, conductor, interviewers, decisions } = setUp();

    say(fakes, "Don't switch.");
    expect(lastTurn(fakes)).toMatch(/The owner's turn: Don't switch\.$/);
    expect(conductor().pin({ skill: null, line: "" })).toEqual({ ok: true });
    expect(
      conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false }),
    ).toMatchObject({ ok: false });

    say(fakes, "OK, you can switch again.");
    expect(lastTurn(fakes)).toContain(`Interviewer: ${GRILLING} (pinned by the owner)`);
    expect(conductor().unpin()).toEqual({ ok: true });

    expect(interviewers().map((job) => job.spec.skill)).toEqual([GRILLING]);
    expect(decisions()).toEqual(["Pin the Interviewer: grilling", "Release the pin on grilling"]);
  });
});

describe("background Jobs", () => {
  it("starts one on an allowed Skill with its purpose, opened with the Skill, purpose and conversation, and feeds it later turns", () => {
    const { engine, fakes, conductor } = setUp();

    expect(conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false })).toEqual({
      ok: true,
    });
    engine.typedTurn("Outdoor pots too");

    const research = fakes.jobs.started[1]!;
    expect(research.spec).toEqual({
      skill: RESEARCH,
      purpose: "soil sensors",
      interviewer: false,
      skills: DISCOVERY.skills,
      writesPrototypeOf: null,
    });
    expect(research.turns[0]).toContain(`/${RESEARCH} soil sensors`);
    expect(research.turns.at(-1)).toBe("Outdoor pots too");
    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job).toMatchObject({ skill: RESEARCH, purpose: "soil sensors", status: "running" });
    expect(fakes.jobs.conductor().turns.at(-1)).toContain(`Background Jobs: ${RESEARCH} for "soil sensors"`);
  });

  it("refuses a Job whose purpose duplicates a running one, however it is cased or punctuated", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });

    expect(
      conductor().startJob({ skill: PROTOTYPE, purpose: "  Research:  soil SENSORS. ", byOwner: false }),
    ).toEqual({
      ok: false,
      error: `A Job for "soil sensors" is already running (${RESEARCH}).`,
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
    conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false });
    conductor().stopJob({ purpose: "sensors", byOwner: false });

    expect(conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false })).toEqual({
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
    conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false });
    const research = fakes.jobs.started[1]!;
    research.calls.ask(question("Is a sensor in budget?"));

    expect(conductor().stopJob({ purpose: "Research: sensors", byOwner: true })).toEqual({ ok: true });

    expect(research.closed).toBe(true);
    expect(session(engine).work.questions.queued).toEqual([]);
    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job.status).toBe("stopped");
    expect(job.events).toEqual(["Started", "Stopped at the owner's word"]);
    expect(decisions()).toEqual(["Stop research: sensors"]);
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
    conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false });

    fakes.jobs.started[1]!.calls.changedCourse("looking at outdoor sensors now that pots are outside");

    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job.events).toEqual([
      "Started",
      "Changed course: looking at outdoor sensors now that pots are outside",
    ]);
  });

  it("shows a failed background Job in Activity without telling the owner the Interviewer stopped", () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "sensors", byOwner: false });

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

describe("status and finished Jobs", () => {
  it("gives every Job, the Interviewer too, the Playbook's allowed Skills", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });

    expect(fakes.jobs.started.map((job) => job.spec.skills)).toEqual([
      DISCOVERY.skills,
      DISCOVERY.skills,
      DISCOVERY.skills,
    ]);
  });

  it("announces a finished background Job once, at the next gap after the owner's turn, then closes it", () => {
    const { engine, fakes, conductor, agentLines, hearAll } = setUp();
    const grilling = fakes.jobs.started[0]!;
    grilling.calls.ask(question("Who waters them now?"));
    hearAll();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    const research = fakes.jobs.started[1]!;

    research.calls.finished("Capacitive sensors last longest outdoors.");
    // Mid-conversation, the owner is not interrupted.
    expect(agentLines()).toEqual(["Who waters them now?"]);
    expect(research.closed).toBe(true);
    const job = session(engine).work.activity.find((j) => j.role === "background")!;
    expect(job.status).toBe("finished");
    expect(job.events).toEqual(["Started", "Finished: Capacitive sensors last longest outdoors."]);

    grilling.calls.ask(question("Indoor or outdoor?"));
    engine.typedTurn("Just me");
    hearAll();
    engine.typedTurn("Indoors");
    hearAll();
    expect(fakes.speech.spoken).toEqual(agentLines());
    expect(agentLines()).toEqual([
      "Who waters them now?",
      'research finished "soil sensors": Capacitive sensors last longest outdoors.',
      "Indoor or outdoor?",
    ]);
    // Its purpose is free again.
    expect(conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false })).toEqual({
      ok: true,
    });
  });

  it("names a Job without its Skill's word, so what is shown and said never repeats it (#95)", () => {
    const { engine, fakes, conductor, agentLines, decisions } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "prototype: settings screen", byOwner: true });
    conductor().startJob({ skill: RESEARCH, purpose: "Research - soil sensors", byOwner: false });
    conductor().startJob({ skill: RESEARCH, purpose: "research for watering apps", byOwner: false });
    fakes.prototypes.running()[0]!.calls.ready("http://127.0.0.1:51234/");

    const names = session(engine)
      .work.activity.filter((j) => j.role === "background")
      .map((j) => j.purpose);
    expect(names).toEqual(["settings screen", "soil sensors", "watering apps"]);
    expect(session(engine).web.prototypes.map((p) => p.purpose)).toEqual(["settings screen"]);
    expect(decisions()).toContain("Start prototype: settings screen");
    // The Skill's word alone is no purpose; the same name with it is the same Job.
    expect(conductor().startJob({ skill: RESEARCH, purpose: "research:", byOwner: false })).toEqual({
      ok: false,
      error: "A Job needs a stated purpose.",
    });
    expect(
      conductor().startJob({ skill: PROTOTYPE, purpose: "settings screen", byOwner: false }),
    ).toMatchObject({ ok: false });
    expect(conductor().showPrototype({ purpose: "prototype: settings screen" })).toEqual({ ok: true });

    fakes.jobs.started.find((j) => j.spec.skill === PROTOTYPE)!.calls.finished("It has a dark mode.");
    expect(agentLines()).toEqual(['prototype finished "settings screen": It has a dark mode.']);
    expect(conductor().stopJob({ purpose: "research: soil sensors", byOwner: false })).toEqual({ ok: true });
  });

  it("drops the Skill's word however the purpose leads with it, and only the Job's own Skill's whole word (#95)", () => {
    const { engine, conductor } = setUp();
    for (const purpose of [
      "Prototype the settings screen",
      "prototype of the login page",
      `${PROTOTYPE}: reminder screen`,
      "Prototype onboarding",
    ])
      conductor().startJob({ skill: PROTOTYPE, purpose, byOwner: false });
    conductor().startJob({ skill: RESEARCH, purpose: "research-backed pricing", byOwner: false });
    conductor().startJob({ skill: RESEARCH, purpose: "prototype for kids", byOwner: false });

    expect(
      session(engine)
        .work.activity.filter((j) => j.role === "background")
        .map((j) => j.purpose),
    ).toEqual([
      "the settings screen",
      "the login page",
      "reminder screen",
      "onboarding",
      "research-backed pricing",
      "prototype for kids",
    ]);
  });

  it("announces a Job that finishes while the gap after the owner's turn is still open at once", () => {
    const { fakes, conductor, agentLines, hearAll } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    fakes.jobs.started[1]!.calls.finished("Capacitive ones.");
    expect(agentLines()).toEqual(['research finished "soil sensors": Capacitive ones.']);
    expect(fakes.speech.spoken).toEqual(agentLines());

    // The gap stays open for the Interviewer's question, said once the finding has been heard.
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    hearAll();
    expect(agentLines().at(-1)).toBe("Who waters them now?");
  });

  it("ignores finished from the Interviewer: it is not a background Job", () => {
    const { fakes, interviewers, agentLines } = setUp();
    fakes.jobs.started[0]!.calls.finished("All done.");
    expect(interviewers()).toHaveLength(1);
    expect(agentLines()).toEqual([]);
  });

  it('answers "How\'s it going?" with where the Interviewer and every background Job stand, having announced a finished one once', () => {
    const { engine, fakes, conductor, agentLines, hearAll } = setUp();
    conductor().pin({ skill: null, line: "" });
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "sketch the reminder screen", byOwner: false });
    fakes.jobs.started.at(-1)!.calls.ask(question("Show the plant's photo?"));
    hearAll();
    engine.typedTurn("ok");
    fakes.jobs.started[1]!.calls.finished("Capacitive ones.");
    hearAll();

    engine.typedTurn("How's it going?");
    expect(conductor().status()).toEqual({ ok: true });
    hearAll();
    expect(fakes.speech.spoken.at(-1)).toBe(agentLines().at(-1));
    expect(agentLines().at(-1)).toBe(
      'grilling is interviewing you, pinned. Running: prototype for "sketch the reminder screen". Finished: research for "soil sensors".',
    );
    engine.typedTurn("Good");
    expect(agentLines().filter((line) => line.startsWith("research finished"))).toHaveLength(1);
  });

  it("announces a Job that finished after the gap closed before the status, so its finding is still said", () => {
    const { engine, fakes, conductor, agentLines, hearAll } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    hearAll();
    fakes.jobs.started[1]!.calls.finished("Capacitive ones.");

    expect(conductor().status()).toEqual({ ok: true });
    hearAll();
    expect(agentLines().slice(-2)).toEqual([
      'research finished "soil sensors": Capacitive ones.',
      'grilling is interviewing you. Nothing is running in the background. Finished: research for "soil sensors".',
    ]);
    engine.typedTurn("Good");
    expect(agentLines().filter((line) => line.startsWith("research finished"))).toHaveLength(1);
  });

  it("keeps a finished Job's line for the next gap when the owner has started talking again", () => {
    const { engine, fakes, conductor, agentLines } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.jobs.started[1]!.calls.finished("Capacitive ones.");
    expect(agentLines()).toEqual([]);

    engine.typedTurn("Just me");
    expect(agentLines()).toEqual(['research finished "soil sensors": Capacitive ones.']);
  });

  it("keeps a finished Job's line while a spoken turn's hold runs, and says it when that turn ends", () => {
    const { fakes, conductor, agentLines } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "soil sensors", byOwner: false });
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "Just me" });
    fakes.jobs.started[1]!.calls.finished("Capacitive ones.");
    expect(agentLines()).toEqual([]);

    fakes.clock.advance(1_500);
    expect(agentLines()).toEqual(['research finished "soil sensors": Capacitive ones.']);
  });

  it("leaves the gap's question to the Interviewer: a suggestion queued while the gap is open is not asked ahead of it", () => {
    const { engine, fakes, conductor, agentLines } = setUp();
    conductor().pin({ skill: null, line: "" });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    expect(agentLines()).toEqual([]);

    fakes.jobs.started[0]!.calls.ask({ ...question("Is this for you alone?"), tag: "blocking" });
    expect(agentLines()).toEqual(["Is this for you alone?"]);
    expect(session(engine).work.questions.queued.map((q) => q.spoken)).toEqual([
      "You pinned grilling; switch to wayfinder for this? I'd switch.",
    ]);
  });

  it("drops an asked suggestion once the pin it was about is released", () => {
    const { engine, fakes, conductor, agentLines, hearAll } = setUp();
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    hearAll();
    conductor().pin({ skill: null, line: "" });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    const suggestion = "You pinned grilling; switch to wayfinder for this? I'd switch.";
    engine.typedTurn("Just me");
    hearAll();
    expect(agentLines().at(-1)).toBe(suggestion);

    conductor().unpin();
    const { questions } = session(engine).work;
    expect([...questions.asked, ...questions.queued].map((q) => q.spoken)).not.toContain(suggestion);
  });

  it("drops a failed Conductor's suggestion: the fresh Conductor is not told of it", () => {
    const { engine, fakes, conductor } = setUp();
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    conductor().pin({ skill: null, line: "" });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    conductor().failed({ kind: "error", message: "the process exited" });

    expect(session(engine).work.questions.queued).toEqual([]);
    engine.typedTurn("still there?");
    expect(fakes.jobs.conductor().turns.at(-1)).not.toContain("Your suggestion");
  });

  it("lets a fresh Conductor suggest once more when the failed one's suggestion was never asked", () => {
    const { engine, fakes, conductor } = setUp();
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    conductor().pin({ skill: null, line: "" });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    conductor().failed({ kind: "error", message: "the process exited" });
    engine.typedTurn("still there?");

    expect(
      conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false }),
    ).toMatchObject({ error: expect.stringContaining("queued for the owner") as unknown });
    expect(session(engine).work.questions.queued).toHaveLength(1);
  });

  it("withdraws an unasked suggestion when the owner's own word switches the Interviewer", () => {
    const { engine, fakes, conductor, interviewers } = setUp();
    fakes.jobs.started[0]!.calls.ask(question("Who waters them now?"));
    conductor().pin({ skill: null, line: "" });
    conductor().switchInterviewer({ skill: WAYFINDER, line: "Mapping.", byOwner: false });
    expect(session(engine).work.questions.queued).toHaveLength(1);

    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Sketching, as you asked.", byOwner: true });
    expect(interviewers().map((job) => job.spec.skill)).toEqual([PROTOTYPE]);
    expect(session(engine).work.questions.queued).toEqual([]);
    engine.typedTurn("ok");
    expect(fakes.jobs.conductor().turns.at(-1)).not.toContain("Your suggestion");
  });

  it("gives no status while the owner is talking", () => {
    const { fakes, conductor, agentLines } = setUp();
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    expect(conductor().status()).toMatchObject({ ok: false });
    expect(agentLines()).toEqual([]);
  });
});
