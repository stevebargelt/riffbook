// A prototype Job's prototype, driven through the Session engine with scripted Jobs, a scripted
// Conductor and the fake prototype runner (src/engine/fakes.ts).

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters, type FakePrototype } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import type { Screen } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const PROTOTYPE = "mattpocock-skills:prototype";
const RESEARCH = "mattpocock-skills:research";
const GRILL_WITH_DOCS = "mattpocock-skills:grill-with-docs";
const PLANTS = "/Users/owner/code/plants";
const SPEC = { title: "Plant reminders", body: "## Problem\n\nPlants die." };
const WORKTREE = "/Users/owner/code/worktrees/plants/riffbook-s1";
const FOLDER = `${WORKTREE}/prototypes/the-watering-screen`;

/** Its worktree made and pushed, as the real runner reports it: its Job's first turn goes then. */
const made = (prototype: FakePrototype) =>
  prototype.calls.folder(`${WORKTREE}/prototypes/${prototype.request.folder}`, "riffbook/s1", WORKTREE);

/** Lets GitHub calls the engine started on its own finish. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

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
  const sessionId = session(engine).session.id;
  const jobFor = (skill: string) => fakes.jobs.running().find((job) => job.spec.skill === skill)!;
  return { engine, fakes, conductor, sessionId, jobFor };
}

describe("a prototype Job's prototype", () => {
  it("starts a prototype for the Session's Project when the Conductor starts a prototype Job", () => {
    const { fakes, conductor, sessionId } = setUp();
    expect(fakes.prototypes.started).toEqual([]);

    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    expect(fakes.prototypes.running().map((p) => p.request)).toEqual([
      { purpose: "the watering screen", projectPath: PLANTS, sessionId, folder: "the-watering-screen" },
    ]);
  });

  it("lets a prototype Job, and no other, write its prototype, in its own Session's worktree", () => {
    const { conductor, jobFor, sessionId } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    expect(jobFor(PROTOTYPE).spec.writesPrototypeOf).toEqual({
      projectPath: PLANTS,
      sessionId,
      folder: "the-watering-screen",
    });
    expect(jobFor(RESEARCH).spec.writesPrototypeOf).toBeNull();
  });

  it("lets a prototype Interviewer write its prototype too", () => {
    const { conductor, jobFor, sessionId } = setUp();
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });

    expect(jobFor(PROTOTYPE).spec).toMatchObject({
      interviewer: true,
      writesPrototypeOf: { projectPath: PLANTS, sessionId, folder: "interview-the-owner" },
    });
  });

  it("names the prototype's folder, worktree and branch in its Job's first turn, with its Skill, the Spec and what has merged into main (#37, #109)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    fakes.issues.merged[PLANTS] = [
      { number: 3, title: "feat: plant list", url: "https://github.com/owner/plants/pull/3" },
      { number: 5, title: "feat: watering\n log", url: "https://github.com/owner/plants/pull/5" },
    ];
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const builder = jobFor(PROTOTYPE);
    await settle();
    // Until Riffbook can say where to write, the Job has nothing to start on, so never searches.
    expect(builder.turns).toEqual([]);

    fakes.prototypes.running()[0]!.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    await settle();

    expect(builder.turns).toHaveLength(1);
    const [first] = builder.turns;
    expect(first).toMatch(/^\/mattpocock-skills:prototype the watering screen\n\nThe conversation so far:\n/);
    expect(first!.slice(first!.indexOf("\n\nRiffbook: write"))).toBe(
      `\n\nRiffbook: write the prototype in ${FOLDER}, its own folder in the Session's worktree ${WORKTREE}, on branch riffbook/s1: ` +
        "only that folder is yours to write in. Riffbook made it and started it from its prototype template, so your work is all there: " +
        "never search the home folder or anywhere outside that worktree for it. " +
        "You cannot run commands there, so only write its files; " +
        "Riffbook commits and pushes them at the end of each of your turns. " +
        "Once it runs, your screenshot tool shows it as the Web view does.\n\n" +
        "The branch started from `main` as it was fetched when Riffbook first made it. Merges that land while you work are not pulled in until the owner says to. " +
        'When they say "pull in main", Riffbook pulls it in, not you, and tells you how it went in a message starting "Riffbook:": never tell the owner to pull it in or run git themselves.\n\n' +
        "The Session has no Spec yet.\n\n" +
        "The pull requests merged into `main`, newest first:\n" +
        "- #5 feat: watering log (https://github.com/owner/plants/pull/5)\n" +
        "- #3 feat: plant list (https://github.com/owner/plants/pull/3)",
    );
  });

  it("sends the owner's turns that came while its worktree was made after its first turn, in order (#109)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    engine.typedTurn("Make the buttons big");

    fakes.prototypes.running()[0]!.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    await settle();

    const turns = jobFor(PROTOTYPE).turns;
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatch(/^\/mattpocock-skills:prototype [^]*\n\nRiffbook: write the prototype in /);
    expect(turns[1]).toMatch(/^Make the buttons big/);
  });

  it("starts the Job with why, when its worktree cannot be made (#109)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    fakes.prototypes.running()[0]!.calls.error("The prototype's worktree failed: origin already has it");
    await settle();

    const turns = jobFor(PROTOTYPE).turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatch(/^\/mattpocock-skills:prototype the watering screen\n/);
    expect(turns[0]).toMatch(
      /\n\nYour prototype reports an error; fix it:\nThe prototype's worktree failed: origin already has it$/,
    );
  });

  it("starts a Job started again on a prototype whose worktree could not be made, told why (#109)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const first = jobFor(PROTOTYPE);
    first.calls.finished("Started on it.");
    // Its worktree fails with no Job on it, so only a Job started later can be told.
    fakes.prototypes.running()[0]!.calls.error("The prototype's worktree failed: origin already has it");

    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const again = jobFor(PROTOTYPE);
    await settle();

    expect(again).not.toBe(first);
    expect(again.turns).toHaveLength(1);
    expect(again.turns[0]).toMatch(/^\/mattpocock-skills:prototype the watering screen\n/);
    expect(again.turns[0]).toMatch(
      /\n\nYour prototype reports an error; fix it:\nThe prototype's worktree failed: origin already has it$/,
    );
    // The Interviewer is told it has no page, not that it is on its way.
    engine.typedTurn("Where is the watering screen?");
    expect(
      fakes.jobs
        .running()
        .find((job) => job.spec.interviewer)!
        .turns.at(-1),
    ).toContain(
      '- "the watering screen": its worktree could not be made, so it has no page; a prototype Job is building it now.',
    );
  });

  it("starts a prototype Interviewer the owner stops before its worktree is made, told why (#109)", async () => {
    const { conductor, jobFor } = setUp();
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });

    conductor().stopJob({ purpose: "interview the owner", byOwner: true });
    await settle();

    const turns = jobFor(PROTOTYPE).turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatch(
      /\n\nRiffbook: the owner stopped the prototype "interview the owner", so there is no prototype for you to write\.$/,
    );
  });

  it("gives the prototype's Job the Session's Spec once it is filed (#37)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    fakes.jobs
      .running()
      .find((job) => job.spec.interviewer)!
      .calls.writeSpec(SPEC);
    await engine.confirm(session(engine).work.confirms.find((c) => c.kind === "spec")!.id);
    await settle();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    fakes.prototypes.running()[0]!.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    await settle();

    const told = jobFor(PROTOTYPE).turns.at(-1)!;
    expect(told).toContain("The Spec, #1: Plant reminders\n\n## Problem\n\nPlants die.");
    expect(told).toContain("No pull requests are merged into `main` yet.");
  });

  it("says so when GitHub cannot list what has merged into main, and still tells the Job where to write (#37)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    fakes.issues.failing = "gh: not logged in";
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    fakes.prototypes.running()[0]!.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    await settle();

    const told = jobFor(PROTOTYPE).turns.at(-1)!;
    expect(told).toContain("\n\nRiffbook: write the prototype in ");
    expect(told).toContain("Riffbook could not read the pull requests merged into `main`: gh: not logged in");
  });

  it("tells the Job of an error only after it is told where to write (#37)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const builder = jobFor(PROTOTYPE);
    const prototype = fakes.prototypes.running()[0]!;

    prototype.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    prototype.calls.error("vite: boom");
    await settle();

    expect(builder.turns).toHaveLength(2);
    expect(builder.turns[0]).toContain("\n\nRiffbook: write the prototype in ");
    expect(builder.turns[1]).toBe("Your prototype reports an error; fix it:\nvite: boom");
  });

  it("starts none for a Job on a Skill outside the Playbook's Prototype Step", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });
    expect(fakes.prototypes.started).toEqual([]);
  });

  it("starts one when prototype becomes the Interviewer", () => {
    const { fakes, conductor } = setUp();
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });
    expect(fakes.prototypes.running()).toHaveLength(1);
  });

  it("keeps the Web view a rail until the prototype's dev server answers, then shows it", () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    expect(session(engine).web.prototypes).toEqual([]);

    fakes.prototypes.running()[0]!.calls.ready("http://127.0.0.1:51234/");

    expect(session(engine).web.prototypes).toEqual([
      { purpose: "the watering screen", url: "http://127.0.0.1:51234/", shown: true },
    ]);
  });

  it("shows a prototype whose dev server already answers as it starts", () => {
    const { engine, fakes, conductor } = setUp();
    const start = fakes.prototypes.start.bind(fakes.prototypes);
    fakes.prototypes.start = (request, calls) => {
      const prototype = start(request, calls);
      calls.ready("http://127.0.0.1:51234/");
      return prototype;
    };

    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    expect(session(engine).web.prototypes).toEqual([
      { purpose: "the watering screen", url: "http://127.0.0.1:51234/", shown: true },
    ]);
  });

  it("sends a build or runtime error to the Job building the prototype, and to no other", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const builder = jobFor(PROTOTYPE);
    const researcher = jobFor(RESEARCH);
    const before = { builder: builder.turns.length, researcher: researcher.turns.length };

    fakes.prototypes.running()[0]!.calls.error("src/App.tsx:4:7 Cannot find name 'plnt'");
    await settle();

    expect(builder.turns.slice(before.builder)).toEqual([
      "Your prototype reports an error; fix it:\nsrc/App.tsx:4:7 Cannot find name 'plnt'",
    ]);
    expect(researcher.turns).toHaveLength(before.researcher);
  });

  it("stops the prototype when its Job stops, and the Web view closes back to a rail", () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;
    prototype.calls.ready("http://127.0.0.1:51234/");

    conductor().stopJob({ purpose: "the watering screen", byOwner: true });

    expect(prototype.stopped).toBe(true);
    expect(session(engine).web.prototypes).toEqual([]);
  });

  it("stops the prototype when the owner leaves the Session", () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    engine.showProjectHome();

    expect(fakes.prototypes.running()).toEqual([]);
  });

  it("ignores what a stopped prototype says after it stopped", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const builder = jobFor(PROTOTYPE);
    const prototype = fakes.prototypes.running()[0]!;
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    const turns = builder.turns.length;

    prototype.calls.ready("http://127.0.0.1:51234/");
    prototype.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    prototype.calls.error("late error");
    await settle();

    expect(session(engine).web.prototypes).toEqual([]);
    expect(builder.turns).toHaveLength(turns);
  });
});

describe("a prototype whose Job has finished (#105)", () => {
  const URL = "http://127.0.0.1:51234/";
  /** A prototype Job that made its worktree, answered on `URL`, and then finished a round of work. */
  function finishedRound() {
    const it = setUp();
    it.conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const first = it.jobFor(PROTOTYPE);
    const prototype = it.fakes.prototypes.running()[0]!;
    prototype.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    prototype.calls.ready(URL);
    first.calls.finished("Three watering-schedule layouts are up.");
    return { ...it, first, prototype };
  }

  it("keeps running in the Web view while the owner goes on answering questions", () => {
    const { engine, fakes, first, prototype } = finishedRound();

    engine.typedTurn("Weekly is enough for most of my plants");

    expect(first.closed).toBe(true);
    expect(prototype.stopped).toBe(false);
    expect(fakes.prototypes.running()).toEqual([prototype]);
    expect(session(engine).web.prototypes).toEqual([
      { purpose: "the watering screen", url: URL, shown: true },
    ]);
  });

  it("is worked on again by a Job started for it later, told its folder in its first turn, on the same dev server", async () => {
    const { engine, fakes, conductor, jobFor, prototype } = finishedRound();
    await settle();
    engine.typedTurn("Change the watering screen to show a calendar");

    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const again = jobFor(PROTOTYPE);

    await settle();

    expect(fakes.prototypes.started).toEqual([prototype]);
    expect(again.spec.writesPrototypeOf).toMatchObject({ folder: "the-watering-screen" });
    expect(again.turns).toHaveLength(1);
    expect(again.turns[0]).toMatch(/^\/mattpocock-skills:prototype the watering screen\n/);
    expect(again.turns[0]).toContain(
      `\n\nRiffbook: write the prototype in ${FOLDER}, its own folder in the Session's worktree ${WORKTREE}, on branch riffbook/s1: only that folder is yours`,
    );
    expect(session(engine).web.prototypes).toEqual([
      { purpose: "the watering screen", url: URL, shown: true },
    ]);

    // The page it edits is the one the Web view shows, and its errors and screenshots are its own.
    prototype.calls.error("src/App.tsx:4:7 Cannot find name 'plnt'");
    prototype.shown = "iVBORw0KGgo=";
    await settle();
    expect(again.turns.at(-1)).toBe(
      "Your prototype reports an error; fix it:\nsrc/App.tsx:4:7 Cannot find name 'plnt'",
    );
    expect(await again.calls.screenshot()).toEqual({ ok: true, png: "iVBORw0KGgo=" });
    const saves = prototype.saved.length;
    again.calls.turnEnded();
    expect(prototype.saved).toHaveLength(saves + 1);
  });

  it("is finished when the owner says so, said once, kept up, and worked on again in its folder (#110)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const first = jobFor(PROTOTYPE);
    const prototype = fakes.prototypes.running()[0]!;
    prototype.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    prototype.calls.ready(URL);
    await settle();
    const finishedLines = () =>
      session(engine).interview.entries.filter(
        (e) => e.speaker === "agent" && e.text.startsWith('prototype finished "the watering screen"'),
      );

    // The owner's word to finish reaches the prototype Job, which then reports finished.
    engine.typedTurn("Finish the watering screen for now and say you are done");
    expect(first.turns.at(-1)).toBe("Finish the watering screen for now and say you are done");
    first.calls.finished("The watering screen shows a weekly schedule.");

    expect(first.closed).toBe(true);
    expect(finishedLines().map((e) => e.text)).toEqual([
      'prototype finished "the watering screen": The watering screen shows a weekly schedule.',
    ]);
    expect(session(engine).work.activity.find((j) => j.purpose === "the watering screen")).toMatchObject({
      status: "finished",
    });
    // The page stays up, and the line is said once, however many turns follow.
    engine.typedTurn("Weekly is enough for most of my plants");
    engine.typedTurn("And I travel a lot");
    expect(finishedLines()).toHaveLength(1);
    expect(prototype.stopped).toBe(false);
    expect(session(engine).web.prototypes).toEqual([
      { purpose: "the watering screen", url: URL, shown: true },
    ]);

    // A later request about it starts its Job again, in the same folder, on the same page.
    engine.typedTurn("Change the watering screen to show a calendar");
    expect(
      conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false }),
    ).toEqual({
      ok: true,
    });
    const again = jobFor(PROTOTYPE);
    await settle();
    expect(again).not.toBe(first);
    expect(fakes.prototypes.started).toEqual([prototype]);
    expect(again.spec.writesPrototypeOf).toEqual(first.spec.writesPrototypeOf);
    expect(again.turns).toHaveLength(1);
    expect(again.turns[0]).toContain(
      `\n\nRiffbook: write the prototype in ${FOLDER}, its own folder in the Session's worktree ${WORKTREE}, on branch riffbook/s1`,
    );
  });

  it("is told to the Job started for it while its worktree is still being made, once it is", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    jobFor(PROTOTYPE).calls.finished("Started on it.");
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const again = jobFor(PROTOTYPE);

    fakes.prototypes.running()[0]!.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    await settle();

    expect(fakes.prototypes.started).toHaveLength(1);
    expect(again.turns).toHaveLength(1);
    expect(again.turns[0]).toContain("\n\nRiffbook: write the prototype in ");
  });

  it("stops only when the owner says to stop it, and the Web view closes back to a rail", () => {
    const { engine, conductor, prototype } = finishedRound();

    expect(conductor().stopJob({ purpose: "the watering screen", byOwner: true })).toEqual({ ok: true });

    expect(prototype.stopped).toBe(true);
    expect(session(engine).web.prototypes).toEqual([]);
    expect(session(engine).work.decisions.map((d) => d.text)).toContain(
      "Stop prototype: the watering screen",
    );
  });

  it("stops when the owner leaves the Session", () => {
    const { engine, prototype } = finishedRound();

    engine.showProjectHome();

    expect(prototype.stopped).toBe(true);
  });

  it("keeps running when its Job fails, until the owner stops it", () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;

    jobFor(PROTOTYPE).calls.failed({ kind: "error", message: "the SDK exited" });

    expect(prototype.stopped).toBe(false);
    expect(jobFor(PROTOTYPE)).toBeUndefined();
    expect(conductor().stopJob({ purpose: "the watering screen", byOwner: true })).toEqual({ ok: true });
    expect(prototype.stopped).toBe(true);
  });

  it("stopped by name while a prototype Interviewer works on it, is saved and shown to that Interviewer no more", async () => {
    const { conductor, fakes, jobFor } = setUp();
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });
    const interviewer = jobFor(PROTOTYPE);
    const prototype = fakes.prototypes.running()[0]!;
    prototype.calls.folder(FOLDER, "riffbook/s1", WORKTREE);
    prototype.calls.ready(URL);
    await settle();

    expect(conductor().stopJob({ purpose: "interview the owner", byOwner: true })).toEqual({ ok: true });

    expect(prototype.stopped).toBe(true);
    expect(interviewer.closed).toBe(false);
    const saves = prototype.saved.length;
    interviewer.calls.turnEnded();
    expect(prototype.saved).toHaveLength(saves);
    expect(await interviewer.calls.screenshot()).toMatchObject({ ok: false });
  });

  it("is not stopped by the Conductor on its own, with or without a Job on it", () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;

    expect(conductor().stopJob({ purpose: "the watering screen", byOwner: false })).toEqual({ ok: true });
    expect(jobFor(PROTOTYPE)).toBeUndefined();
    expect(prototype.stopped).toBe(false);

    expect(conductor().stopJob({ purpose: "the watering screen", byOwner: false })).toEqual({
      ok: false,
      error: `The prototype "the watering screen" stops only at the owner's word, and no Job works on it now.`,
    });
    expect(prototype.stopped).toBe(false);
  });
});

describe("the prototype's branch", () => {
  /** A prototype Job whose worktree is pushed on `branch`. */
  const pushed = (
    fakes: ReturnType<typeof setUp>["fakes"],
    conductor: ReturnType<typeof setUp>["conductor"],
    branch: string,
  ) => {
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    fakes.prototypes.running().at(-1)!.calls.folder(FOLDER, branch, WORKTREE);
  };
  /** The interviewer writes the Spec and the owner confirms it. */
  const fileSpec = async (engine: SessionEngine, fakes: ReturnType<typeof setUp>["fakes"]) => {
    fakes.jobs
      .running()
      .find((job) => job.spec.interviewer)!
      .calls.writeSpec(SPEC);
    await engine.confirm(session(engine).work.confirms.find((c) => c.kind === "spec")!.id);
    await settle();
  };
  const LINK =
    "Prototype: [`riffbook/s1`](https://github.com/owner/plants/tree/riffbook/s1), its branch, pushed with no pull request. It is never merged.";

  it("is linked from the Spec once the Spec is filed, when it was pushed first", async () => {
    const { engine, fakes, conductor } = setUp();
    pushed(fakes, conductor, "riffbook/s1");
    await settle();
    expect(fakes.issues.issues).toEqual([]);

    await fileSpec(engine, fakes);

    expect(fakes.issues.issues[0]!.comments).toEqual([LINK]);
  });

  it("is linked from a Spec already filed as soon as it is pushed", async () => {
    const { engine, fakes, conductor } = setUp();
    await fileSpec(engine, fakes);

    pushed(fakes, conductor, "riffbook/s1");
    await settle();

    expect(fakes.issues.issues[0]!.comments).toEqual([LINK]);
  });

  it("is linked once, however often its prototype starts again", async () => {
    const { engine, fakes, conductor } = setUp();
    await fileSpec(engine, fakes);
    pushed(fakes, conductor, "riffbook/s1");
    await settle();
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });

    pushed(fakes, conductor, "riffbook/s1");
    pushed(fakes, conductor, "riffbook/s1");
    await settle();

    expect(fakes.issues.issues[0]!.comments).toEqual([LINK]);
  });

  it("is linked in a later sitting, from the Session as kept in app data", async () => {
    const { engine, fakes, conductor } = setUp();
    pushed(fakes, conductor, "riffbook/s1");
    const id = session(engine).session.id;
    engine.showProjectHome();
    expect(fakes.appData.sessions(PLANTS).find((r) => r.id === id)?.prototype).toEqual({
      branch: "riffbook/s1",
    });

    engine.openSession(id);
    engine.typedTurn("Let's write it up");
    await fileSpec(engine, fakes);

    expect(fakes.issues.issues[0]!.comments).toEqual([LINK]);
    expect(fakes.appData.sessions(PLANTS).find((r) => r.id === id)?.prototype).toEqual({
      branch: "riffbook/s1",
      linked: true,
    });
  });

  it("says so when it cannot be linked, and links it the next time its prototype starts", async () => {
    const { engine, fakes, conductor } = setUp();
    await fileSpec(engine, fakes);
    fakes.issues.failing = "gh: HTTP 502";

    pushed(fakes, conductor, "riffbook/s1");
    await settle();

    expect(session(engine).interview.notice).toBe(
      "Could not link the prototype's branch riffbook/s1 from the Spec (#1): gh: HTTP 502",
    );
    fakes.issues.failing = null;
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    pushed(fakes, conductor, "riffbook/s1");
    await settle();
    expect(fakes.issues.issues[0]!.comments).toEqual([LINK]);
  });

  it("is linked when the Session is opened again, after it could not be", async () => {
    const { engine, fakes, conductor } = setUp();
    await fileSpec(engine, fakes);
    fakes.issues.failing = "gh: HTTP 502";
    pushed(fakes, conductor, "riffbook/s1");
    await settle();
    expect(fakes.issues.issues[0]!.comments).toEqual([]);
    const id = session(engine).session.id;
    engine.showProjectHome();

    fakes.issues.failing = null;
    engine.openSession(id);
    await settle();

    expect(fakes.issues.issues[0]!.comments).toEqual([LINK]);
    expect(fakes.appData.sessions(PLANTS).find((r) => r.id === id)?.prototype).toEqual({
      branch: "riffbook/s1",
      linked: true,
    });
  });
});

describe("what a prototype Job writes, and its screenshot", () => {
  it("commits and pushes the prototype at the end of each of its Job's turns, and when it stops", () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;
    expect(prototype.saved).toEqual([]);

    jobFor(PROTOTYPE).calls.turnEnded();
    jobFor(PROTOTYPE).calls.turnEnded();
    expect(prototype.saved).toEqual([{ stopped: false }, { stopped: false }]);

    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    // Saved before its dev server stops, so what it wrote mid-turn lands on the branch too.
    expect(prototype.saved).toEqual([{ stopped: false }, { stopped: false }, { stopped: false }]);
    expect(prototype.stopped).toBe(true);
  });

  it("says in the Job's Activity when its prototype could not be pushed", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    fakes.prototypes.running()[0]!.saveFailing = "rejected: non-fast-forward";

    jobFor(PROTOTYPE).calls.turnEnded();
    await settle();

    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events).toContain("Could not push the prototype: rejected: non-fast-forward");
  });

  it("gives the prototype's Job a screenshot of it as the Web view shows it", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;
    prototype.calls.ready("http://127.0.0.1:5173/");
    prototype.shown = "iVBORw0KGgo=";

    expect(await jobFor(PROTOTYPE).calls.screenshot()).toEqual({ ok: true, png: "iVBORw0KGgo=" });
  });

  it("says there is nothing to take a screenshot of before the prototype runs, and after it stops", async () => {
    const { conductor, jobFor, fakes } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const builder = jobFor(PROTOTYPE);
    const nothing = {
      ok: false,
      error: "No prototype is running in the Web view yet, so there is nothing to take a screenshot of.",
    };

    expect(await builder.calls.screenshot()).toEqual(nothing);

    fakes.prototypes.running()[0]!.calls.ready("http://127.0.0.1:5173/");
    fakes.prototypes.running()[0]!.shown = "iVBORw0KGgo=";
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    expect(await builder.calls.screenshot()).toEqual(nothing);
  });

  it("says why when the Web view cannot show the prototype for its screenshot", async () => {
    const { conductor, jobFor, fakes } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    fakes.prototypes.running()[0]!.calls.ready("http://127.0.0.1:5173/");

    expect(await jobFor(PROTOTYPE).calls.screenshot()).toEqual({
      ok: false,
      error: "Could not take a screenshot of the prototype: the Web view is not showing this prototype",
    });
  });

  it("refuses a screenshot to a Job that runs no prototype", async () => {
    const { conductor, jobFor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });

    expect(await jobFor(RESEARCH).calls.screenshot()).toEqual({
      ok: false,
      error: "Only a prototype's Job can take a screenshot of it.",
    });
  });
});

describe("several prototypes in the Web view", () => {
  const WATERING = "http://127.0.0.1:51234/";
  const SETTINGS = "http://127.0.0.1:51235/";
  /** Two prototype Jobs, the watering screen started first; each dev server answers when told. */
  function twoPrototypes() {
    const it = setUp();
    it.conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    it.conductor().startJob({ skill: PROTOTYPE, purpose: "the settings screen", byOwner: false });
    const [watering, settings] = it.fakes.prototypes.running();
    made(watering!);
    made(settings!);
    const shown = () =>
      session(it.engine)
        .web.prototypes.filter((p) => p.shown)
        .map((p) => p.purpose);
    return { ...it, watering: watering!, settings: settings!, shown };
  }

  it("gives each its own folder in the Session's worktree, named for its purpose, its Job writing only there (#93)", () => {
    const { watering, settings, fakes, sessionId } = twoPrototypes();

    expect(watering.request).toEqual({
      purpose: "the watering screen",
      projectPath: PLANTS,
      sessionId,
      folder: "the-watering-screen",
    });
    expect(settings.request).toEqual({
      purpose: "the settings screen",
      projectPath: PLANTS,
      sessionId,
      folder: "the-settings-screen",
    });
    expect(fakes.jobs.running().flatMap((job) => job.spec.writesPrototypeOf ?? [])).toEqual([
      { projectPath: PLANTS, sessionId, folder: "the-watering-screen" },
      { projectPath: PLANTS, sessionId, folder: "the-settings-screen" },
    ]);
  });

  it("runs both side by side as two tabs, each its own dev server (#93)", () => {
    const { engine, watering, settings } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);

    expect(session(engine).web.prototypes.map((p) => p.url)).toEqual([WATERING, SETTINGS]);
    expect([watering.stopped, settings.stopped]).toEqual([false, false]);
  });

  it("pulls in main for neither until both Jobs have ended their turns, since one's rebase replays the other's folder too (#93)", async () => {
    const { conductor, fakes, watering, settings } = twoPrototypes();
    await settle();
    const [wateringJob, settingsJob] = fakes.jobs.running().filter((job) => job.spec.skill === PROTOTYPE);
    wateringJob!.calls.turnEnded();

    expect(conductor().pullInMain()).toEqual({ ok: true });
    await settle();
    expect([watering.pulledIn, settings.pulledIn]).toEqual([0, 0]);

    settingsJob!.calls.turnEnded();
    await settle();
    expect([watering.pulledIn, settings.pulledIn]).toEqual([1, 1]);
  });

  it("waits again for a Job that starts writing while the other one finishes, before pulling in main for both (#93)", async () => {
    const { conductor, fakes, watering, settings } = twoPrototypes();
    await settle();
    const [wateringJob, settingsJob] = fakes.jobs.running().filter((job) => job.spec.skill === PROTOTYPE);
    wateringJob!.calls.turnEnded();
    expect(conductor().pullInMain()).toEqual({ ok: true });
    await settle();

    // The watering screen's Job is told of an error, and writes again, before the settings one ends its turn.
    watering.calls.error("Cannot find module './Gauge'");
    await settle();
    settingsJob!.calls.turnEnded();
    await settle();
    expect([watering.pulledIn, settings.pulledIn]).toEqual([0, 0]);

    wateringJob!.calls.turnEnded();
    await settle();
    expect([watering.pulledIn, settings.pulledIn]).toEqual([1, 1]);
  });

  it("refuses a second prototype whose folder would be the first one's, so neither writes over the other (#93)", () => {
    const { conductor, fakes } = setUp();
    const long = `the ${"very ".repeat(20)}long`;
    conductor().startJob({ skill: PROTOTYPE, purpose: `${long} watering screen`, byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "\u00c9cran d'arrosage", byOwner: false });

    expect(
      conductor().startJob({ skill: PROTOTYPE, purpose: `${long} settings screen`, byOwner: false }),
    ).toEqual({
      ok: false,
      error: `The prototype for "${long} watering screen" already runs in the folder prototypes/the-${"very-".repeat(11)}v: give this one a purpose whose first words differ.`,
    });
    // The same words with its É written as E and a combining accent, as macOS may hand it on.
    expect(
      conductor().startJob({ skill: PROTOTYPE, purpose: "E\u0301cran d'arrosage", byOwner: false }),
    ).toEqual({
      ok: false,
      error: `A Job for "\u00c9cran d'arrosage" is already running (${PROTOTYPE}).`,
    });
    expect(fakes.prototypes.running().map((p) => p.request.folder)).toEqual([
      `the-${"very-".repeat(11)}v`,
      "écran-d-arrosage",
    ]);
  });

  it("names a prototype's folder for its purpose's words alone, so the same purpose finds the same folder (#93)", () => {
    const { conductor, fakes } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "  The Watering   Screen!", byOwner: false });
    // Its É written as E and a combining accent, as macOS may hand it on.
    conductor().startJob({ skill: PROTOTYPE, purpose: "Écran d'arrosage", byOwner: false });

    expect(fakes.prototypes.running().map((p) => p.request.folder)).toEqual([
      "the-watering-screen",
      "écran-d-arrosage",
    ]);
  });

  it("keeps a long purpose's folder name to 60 characters, under the 255 bytes macOS allows a name (#93)", () => {
    const { conductor, fakes, jobFor } = setUp();
    const purpose = `the ${"very ".repeat(20)}long settings screen`;
    conductor().startJob({ skill: PROTOTYPE, purpose, byOwner: false });

    const folder = fakes.prototypes.running()[0]!.request.folder;
    expect(folder).toBe(`the-${"very-".repeat(11)}v`);
    expect(jobFor(PROTOTYPE).spec.writesPrototypeOf?.folder).toBe(folder);
  });

  it("lists each by its Job's purpose, oldest first, and shows the first", () => {
    const { engine, watering, settings } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);

    expect(session(engine).web.prototypes).toEqual([
      { purpose: "the watering screen", url: WATERING, shown: true },
      { purpose: "the settings screen", url: SETTINGS, shown: false },
    ]);
  });

  it("keeps showing the first to answer when an older one answers after it", () => {
    const { watering, settings, shown } = twoPrototypes();
    settings.calls.ready(SETTINGS);
    watering.calls.ready(WATERING);
    expect(shown()).toEqual(["the settings screen"]);
  });

  it("switches when the owner clicks a tab, and never again on its own after edits", () => {
    const { engine, jobFor, watering, settings, shown } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);

    engine.showPrototype("the settings screen");
    expect(shown()).toEqual(["the settings screen"]);

    // The watering screen's Job edits it, its dev server reloads, and it reports an error.
    jobFor(PROTOTYPE).calls.turnEnded();
    watering.calls.ready(WATERING);
    watering.calls.error("src/App.tsx:1:1 oops");
    expect(shown()).toEqual(["the settings screen"]);
  });

  it("switches when the owner asks by voice, through the Conductor", () => {
    const { conductor, watering, settings, shown } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);

    expect(conductor().showPrototype({ purpose: "The settings screen." })).toEqual({ ok: true });
    expect(shown()).toEqual(["the settings screen"]);
  });

  it("refuses to show by voice a prototype that is not in the Web view, naming those that are", () => {
    const { conductor, watering, shown } = twoPrototypes();
    watering.calls.ready(WATERING);

    expect(conductor().showPrototype({ purpose: "the settings screen" })).toEqual({
      ok: false,
      error: 'No prototype for "the settings screen" is in the Web view. It has: "the watering screen".',
    });
    expect(shown()).toEqual(["the watering screen"]);
  });

  it("ignores a click on a prototype that is not in the Web view", () => {
    const { engine, watering, shown } = twoPrototypes();
    watering.calls.ready(WATERING);
    engine.showPrototype("the settings screen");
    expect(shown()).toEqual(["the watering screen"]);
  });

  it("shows the oldest left when the one shown stops, and keeps it when a newer one answers", () => {
    const { conductor, fakes, watering, settings, shown } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);
    conductor().showPrototype({ purpose: "the settings screen" });

    conductor().stopJob({ purpose: "the settings screen", byOwner: true });
    expect(shown()).toEqual(["the watering screen"]);

    conductor().startJob({ skill: PROTOTYPE, purpose: "the history screen", byOwner: false });
    fakes.prototypes.running().at(-1)!.calls.ready("http://127.0.0.1:51236/");
    expect(shown()).toEqual(["the watering screen"]);
  });

  it("keeps a hidden prototype running, its errors going to its own Job", async () => {
    const { engine, fakes, watering, settings } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);
    await settle();
    const settingsJob = fakes.jobs.running().find((job) => job.spec.purpose === "the settings screen")!;
    const before = settingsJob.turns.length;

    settings.calls.error("src/Settings.tsx:2:3 Cannot find name 'tme'");
    await settle();

    expect(settings.stopped).toBe(false);
    expect(session(engine).web.prototypes.find((p) => p.purpose === "the settings screen")?.shown).toBe(
      false,
    );
    expect(settingsJob.turns.slice(before)).toEqual([
      "Your prototype reports an error; fix it:\nsrc/Settings.tsx:2:3 Cannot find name 'tme'",
    ]);
  });

  it("tells the Conductor which prototypes the Web view has, and which it shows", () => {
    const { engine, fakes, watering, settings } = twoPrototypes();
    watering.calls.ready(WATERING);
    settings.calls.ready(SETTINGS);

    engine.typedTurn("Show me the settings one");

    expect(fakes.jobs.conductor().turns.at(-1)).toContain(
      'Web view: "the watering screen" (shown); "the settings screen"',
    );
  });
});

describe("a Ticket held while its prototype runs", () => {
  const TICKET = { title: "Remind me to water", body: "## What to build\n\nA daily reminder." };
  /** A prototype Job for the watering screen, and a filed Spec (#1). */
  async function withPrototypeAndSpec() {
    const it = setUp();
    it.conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const interviewer = () => it.fakes.jobs.running().find((job) => job.spec.interviewer)!;
    interviewer().calls.writeSpec(SPEC);
    await it.engine.confirm(session(it.engine).work.confirms.find((c) => c.kind === "spec")!.id);
    await settle();
    /** The Interviewer proposes the Ticket, in the area of `prototype`, and the owner confirms it. */
    const file = async (prototype: string | null) => {
      interviewer().calls.fileTicket({ ...TICKET, prototype });
      await it.engine.confirm(session(it.engine).work.confirms.find((c) => c.kind === "ticket")!.id);
      await settle();
    };
    const ticket = () => it.fakes.issues.issues.find((i) => i.number === 2)!;
    const kept = () => it.fakes.appData.sessions(PLANTS).find((r) => r.id === it.sessionId)!;
    return { ...it, interviewer, file, ticket, kept };
  }

  it("is filed under the Spec without ready-for-agent while a prototype on its purpose runs", async () => {
    const { engine, fakes, file, ticket, kept } = await withPrototypeAndSpec();

    await file("The watering screen");

    expect(ticket().labels).toEqual([]);
    expect(fakes.issues.issues[0]!.subIssues).toEqual([2]);
    expect(engine.viewModel().screen).toMatchObject({
      work: { tickets: [{ number: 2, title: TICKET.title, held: "the watering screen" }], build: [] },
    });
    expect(kept().tickets).toEqual([{ number: 2, title: TICKET.title, held: "the watering screen" }]);
  });

  it("gets ready-for-agent when the owner stops that prototype", async () => {
    const { engine, conductor, file, ticket, kept } = await withPrototypeAndSpec();
    await file("the watering screen");

    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    await settle();

    expect(ticket().labels).toEqual(["ready-for-agent"]);
    expect(kept().tickets).toEqual([{ number: 2, title: TICKET.title, released: true }]);
    expect(session(engine).work.tickets).toEqual([{ number: 2, title: TICKET.title, held: null }]);
    expect(session(engine).work.build.map((row) => row.number)).toEqual([2]);
  });

  it("stays held after that prototype's Job finishes, while the prototype runs on (#105)", async () => {
    const { fakes, conductor, jobFor, file, ticket } = await withPrototypeAndSpec();
    await file("the watering screen");

    jobFor(PROTOTYPE).calls.finished("The layouts are up.");
    await settle();

    expect(fakes.prototypes.running()).toHaveLength(1);
    expect(ticket().labels).toEqual([]);

    // The owner stops the prototype by name, with no Job on it: the Ticket is released then.
    expect(conductor().stopJob({ purpose: "the watering screen", byOwner: true })).toEqual({ ok: true });
    await settle();
    expect(fakes.prototypes.running()).toEqual([]);
    expect(ticket().labels).toEqual(["ready-for-agent"]);
  });

  it("gets ready-for-agent when the owner releases it by voice, while the prototype runs on", async () => {
    const { engine, fakes, conductor, file, ticket } = await withPrototypeAndSpec();
    await file("the watering screen");

    expect(conductor().releaseTicket({ number: 2 })).toEqual({ ok: true });
    await settle();

    expect(ticket().labels).toEqual(["ready-for-agent"]);
    expect(session(engine).work.decisions.map((d) => d.text)).toContain(
      "Release Ticket #2: Remind me to water",
    );
    expect(fakes.prototypes.running()).toHaveLength(1);
  });

  it("refuses to release by voice a Ticket that is not held", async () => {
    const { conductor, file } = await withPrototypeAndSpec();
    await file(null);
    expect(conductor().releaseTicket({ number: 2 })).toEqual({
      ok: false,
      error: "Ticket #2 is not held. Held Tickets: none.",
    });
  });

  it("is refused for a prototype that is not running, naming those that are", async () => {
    const { interviewer } = await withPrototypeAndSpec();
    expect(interviewer().calls.fileTicket({ ...TICKET, prototype: "the settings screen" })).toEqual({
      ok: false,
      error:
        'No prototype for "the settings screen" is running. Running prototypes: "the watering screen". Give one of them, or null when the Ticket is in none of their areas.',
    });
  });

  it("is released at once when its prototype stopped before the owner confirmed it", async () => {
    const { engine, conductor, interviewer, ticket } = await withPrototypeAndSpec();
    interviewer().calls.fileTicket({ ...TICKET, prototype: "the watering screen" });
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });

    await engine.confirm(session(engine).work.confirms.find((c) => c.kind === "ticket")!.id);
    await settle();

    expect(ticket().labels).toEqual(["ready-for-agent"]);
  });

  it("is released when the owner leaves the Session, which is then Building", async () => {
    const { engine, file, ticket, kept } = await withPrototypeAndSpec();
    await file("the watering screen");

    engine.showProjectHome();
    await settle();

    expect(ticket().labels).toEqual(["ready-for-agent"]);
    expect(kept()).toMatchObject({ state: "Building", tickets: [{ number: 2, released: true }] });
  });

  it("stays held when GitHub refuses its label, says why, and is released when the Session opens again", async () => {
    const { engine, fakes, conductor, file, ticket, kept, sessionId } = await withPrototypeAndSpec();
    await file("the watering screen");
    const addLabels = fakes.issues.addLabels.bind(fakes.issues);
    fakes.issues.addLabels = () => Promise.reject(new Error("HTTP 502"));

    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    await settle();
    expect(ticket().labels).toEqual([]);
    expect(kept().tickets).toEqual([{ number: 2, title: TICKET.title, held: "the watering screen" }]);
    expect(session(engine).interview.notice).toBe(
      "Could not release the Ticket #2 (Remind me to water): HTTP 502",
    );

    fakes.issues.addLabels = addLabels;
    engine.showProjectHome();
    engine.openSession(sessionId);
    await settle();
    expect(ticket().labels).toEqual(["ready-for-agent"]);
  });

  it("says on its confirm which prototype it waits on, and no longer once that Job stops", async () => {
    const { engine, conductor, interviewer } = await withPrototypeAndSpec();
    interviewer().calls.fileTicket({ ...TICKET, prototype: "The watering screen." });
    const confirm = () => session(engine).work.confirms.find((c) => c.kind === "ticket");
    expect(confirm()).toMatchObject({ prototype: "the watering screen" });

    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    expect(confirm()).toMatchObject({ prototype: null });
  });

  it("is released at the next build check when Riffbook quit while its prototype ran", async () => {
    const { fakes, file, ticket, kept } = await withPrototypeAndSpec();
    await file("the watering screen");
    // Riffbook quits: its Jobs end with the agent host, and a new engine starts on the same app data.
    const restarted = createSessionEngine(fakes.adapters, DISCOVERY);
    expect(ticket().labels).toEqual([]);

    const check = await restarted.checkBuild();

    expect(ticket().labels).toEqual(["ready-for-agent"]);
    expect(kept()).toMatchObject({ state: "Building", tickets: [{ number: 2, released: true }] });
    expect(check.building).toBe(true);
  });

  it("is released at the next build check when GitHub refused its label as its prototype stopped", async () => {
    const { engine, fakes, conductor, file, ticket } = await withPrototypeAndSpec();
    await file("the watering screen");
    const addLabels = fakes.issues.addLabels.bind(fakes.issues);
    fakes.issues.addLabels = () => Promise.reject(new Error("HTTP 502"));
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    await settle();

    // Still refused: the check says to look again, and the Ticket stays held.
    expect(await engine.checkBuild()).toMatchObject({ building: true });
    expect(ticket().labels).toEqual([]);

    fakes.issues.addLabels = addLabels;
    await engine.checkBuild();
    expect(ticket().labels).toEqual(["ready-for-agent"]);
  });

  it("stays held through a build check while its prototype runs", async () => {
    const { engine, file, ticket } = await withPrototypeAndSpec();
    await file("the watering screen");
    await engine.checkBuild();
    expect(ticket().labels).toEqual([]);
  });

  it("is said aloud when it is released", async () => {
    const { engine, fakes, conductor, file } = await withPrototypeAndSpec();
    await file("the watering screen");
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    await settle();

    fakes.speech.finish();
    engine.typedTurn("Good.");
    expect(
      session(engine)
        .interview.entries.filter((e) => e.speaker === "agent")
        .map((e) => e.text),
    ).toEqual(
      expect.arrayContaining([
        'Filed Ticket 2: Remind me to water, held while the prototype for "the watering screen" runs.',
        "Released Ticket 2: Remind me to water.",
      ]),
    );
  });
});

describe('"pull in main" (#37)', () => {
  const agentLines = (engine: SessionEngine) =>
    session(engine)
      .interview.entries.filter((e) => e.speaker === "agent")
      .map((e) => e.text);

  it("rebases the running prototype onto main, tells its Job what has merged, and tells the owner", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    const before = builder.turns.length;
    fakes.issues.merged[PLANTS] = [
      { number: 8, title: "feat: reminders", url: "https://github.com/owner/plants/pull/8" },
    ];
    prototype.newOnMain = ["feat: reminders (#8)"];

    expect(conductor().pullInMain()).toEqual({ ok: true });
    await settle();
    expect(prototype.pulledIn).toBe(0);
    builder.calls.turnEnded();
    await settle();

    expect(prototype.pulledIn).toBe(1);
    expect(builder.turns.slice(before)).toEqual([
      "Riffbook: the owner pulled in `main`: your prototype's branch is rebased onto `main` as it was just fetched, " +
        "so files outside your prototype folder may have changed. The commits it brought in, newest first:\n" +
        "- feat: reminders (#8)\n\n" +
        "The Session has no Spec yet.\n\n" +
        "The pull requests merged into `main`, newest first:\n" +
        "- #8 feat: reminders (https://github.com/owner/plants/pull/8)",
    ]);
    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events).toEqual(expect.arrayContaining(["Pulling in main", "Pulled in main"]));
    expect(agentLines(engine)).toContain('Pulled main into "the watering screen".');
    expect(session(engine).work.decisions.map((d) => d.text)).toEqual(["Pull in main"]);
  });

  it("rebases a prototype whose Job has finished, and tells the Job working on it by then (#105)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    jobFor(PROTOTYPE).calls.finished("The layouts are up.");
    prototype.newOnMain = ["feat: reminders (#8)"];

    expect(conductor().pullInMain()).toEqual({ ok: true });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    await settle();

    expect(prototype.pulledIn).toBe(1);
    expect(jobFor(PROTOTYPE).turns.at(-1)).toMatch(/^Riffbook: the owner pulled in `main`/);
  });

  it("brings in a commit pushed straight to main, with no pull request, and tells the Job of it (#77)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    builder.calls.turnEnded();
    const before = builder.turns.length;
    prototype.newOnMain = ["chore: later merge"];

    conductor().pullInMain();
    await settle();

    expect(prototype.pulledIn).toBe(1);
    expect(builder.turns.slice(before)).toHaveLength(1);
    expect(builder.turns.at(-1)).toContain(
      "The commits it brought in, newest first:\n- chore: later merge\n\n",
    );
    expect(builder.turns.at(-1)).toContain("No pull requests are merged into `main` yet.");
    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events.slice(-2)).toEqual(["Pulling in main", "Pulled in main"]);
    expect(agentLines(engine)).toContain('Pulled main into "the watering screen".');
  });

  it('says so when main has nothing new, never "Pulled", and tells the Job so (#77, #86)', async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    builder.calls.turnEnded();
    const before = builder.turns.length;

    conductor().pullInMain();
    await settle();

    expect(prototype.pulledIn).toBe(1);
    expect(builder.turns.slice(before)).toEqual([
      "Riffbook: the owner asked to pull in `main`, and your prototype's branch already had everything on it, so nothing changed. " +
        "Riffbook has told the owner; do not tell them to pull it in themselves.",
    ]);
    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events.slice(-2)).toEqual(["Pulling in main", "Nothing new on main"]);
    expect(agentLines(engine)).toEqual([
      '"the watering screen" already has everything on main, so there was nothing to pull in.',
    ]);
  });

  it('answers each "pull in main" with its own outcome, even after the Interviewer has spoken (#86)', async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    jobFor(PROTOTYPE).calls.turnEnded();
    const interviewer = () => fakes.jobs.running().find((job) => job.spec.interviewer)!;
    const said = () => agentLines(engine);

    prototype.newOnMain = ["chore: later merge"];
    engine.typedTurn("pull in main");
    // The Interviewer answers the turn before the pull is done: the gap after it has closed.
    interviewer().calls.reply("Sure.");
    fakes.speech.finish();
    conductor().pullInMain();
    await settle();
    jobFor(PROTOTYPE).calls.turnEnded();
    jobFor(PROTOTYPE).calls.turnEnded();
    await settle();
    expect(prototype.pulledIn).toBe(1);
    expect(said().at(-1)).toBe('Pulled main into "the watering screen".');

    fakes.speech.finish();
    prototype.newOnMain = [];
    engine.typedTurn("pull in main");
    expect(said().filter((line) => line === 'Pulled main into "the watering screen".')).toHaveLength(1);
    conductor().pullInMain();
    await settle();
    jobFor(PROTOTYPE).calls.turnEnded();
    jobFor(PROTOTYPE).calls.turnEnded();
    await settle();
    expect(prototype.pulledIn).toBe(2);
    expect(said().at(-1)).toBe(
      '"the watering screen" already has everything on main, so there was nothing to pull in.',
    );
    expect(said().filter((line) => line === 'Pulled main into "the watering screen".')).toHaveLength(1);
  });

  it("tells the Interviewer that Riffbook pulls in main, so it does not tell the owner to (#86)", async () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    const before = interviewer.turns.length;

    conductor().pullInMain();

    expect(interviewer.turns.slice(before)).toEqual([
      'Riffbook: Riffbook is pulling `main` into the prototype "the watering screen" for the owner, and tells them how it went. ' +
        "Do not reply about it, and never tell the owner to pull it in or run git themselves.",
    ]);
  });

  it("tells the Interviewer once for the whole request, however many prototypes run (#86)", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the settings screen", byOwner: false });
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    const before = interviewer.turns.length;

    conductor().pullInMain();

    expect(interviewer.turns.slice(before)).toEqual([
      'Riffbook: Riffbook is pulling `main` into the prototypes "the watering screen", "the settings screen" for the owner, and tells them how it went. ' +
        "Do not reply about it, and never tell the owner to pull it in or run git themselves.",
    ]);
  });

  it("tells a prototype Interviewer only how its own pull went (#86)", async () => {
    const { fakes, conductor } = setUp();
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    interviewer.calls.turnEnded();
    const before = interviewer.turns.length;

    conductor().pullInMain();
    await settle();

    expect(interviewer.turns.slice(before)).toEqual([
      "Riffbook: the owner asked to pull in `main`, and your prototype's branch already had everything on it, so nothing changed. " +
        "Riffbook has told the owner; do not tell them to pull it in themselves.",
    ]);
  });

  it("holds the outcome while the owner is talking, and says it as their turn ends (#86)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    jobFor(PROTOTYPE).calls.turnEnded();
    const nothingNew =
      '"the watering screen" already has everything on main, so there was nothing to pull in.';

    conductor().pullInMain();
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "Update", transcript: "and the colours" });
    await settle();
    expect(fakes.prototypes.running()[0]!.pulledIn).toBe(1);
    expect(agentLines(engine)).not.toContain(nothingNew);

    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "and the colours" });
    expect(agentLines(engine)).not.toContain(nothingNew);
    // The turn ends once the hold after Flux's end of turn runs out.
    fakes.clock.advance(1_500);

    expect(agentLines(engine)).toContain(nothingNew);
  });

  it("says a held outcome when a turn ends with no words, not at the owner's next turn (#86)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    jobFor(PROTOTYPE).calls.turnEnded();
    const nothingNew =
      '"the watering screen" already has everything on main, so there was nothing to pull in.';

    conductor().pullInMain();
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    await settle();
    expect(agentLines(engine)).not.toContain(nothingNew);

    // A cough: Flux ends the turn with no words, so it is no turn of the owner's.
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "" });

    expect(agentLines(engine)).toContain(nothingNew);
  });

  it("says a held outcome when the owner mutes mid-turn before saying a word (#86)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    jobFor(PROTOTYPE).calls.turnEnded();
    const nothingNew =
      '"the watering screen" already has everything on main, so there was nothing to pull in.';

    conductor().pullInMain();
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    await settle();
    expect(agentLines(engine)).not.toContain(nothingNew);

    engine.setMic({ muted: true });

    expect(agentLines(engine)).toContain(nothingNew);
  });

  it("still pulls once the Job is quiet when one turn's end also ended a turn sent during it (#77)", async () => {
    // The Agent SDK folds a turn sent while another runs into that one: both end with one result.
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    // Its first turn is still open, and the owner's words "pull in main" are sent to it too.
    engine.typedTurn("pull in main");
    expect(conductor().pullInMain()).toEqual({ ok: true });
    builder.calls.turnEnded();
    await settle();
    expect(prototype.pulledIn).toBe(0);

    fakes.clock.advance(59_000);
    await settle();
    expect(prototype.pulledIn).toBe(0);
    fakes.clock.advance(1_000);
    await settle();
    expect(prototype.pulledIn).toBe(1);
  });

  it("waits for the Job's quiet to last while it still writes (#77)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    conductor().pullInMain();
    fakes.clock.advance(50_000);
    builder.calls.text("Still writing");
    fakes.clock.advance(50_000);
    await settle();
    expect(prototype.pulledIn).toBe(0);
    fakes.clock.advance(10_000);
    await settle();
    expect(prototype.pulledIn).toBe(1);
  });

  it("waits while the Job's turn is all tool calls, with no text (#77)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    conductor().pullInMain();
    for (let i = 0; i < 4; i++) {
      fakes.clock.advance(30_000);
      builder.calls.working();
    }
    await settle();
    expect(prototype.pulledIn).toBe(0);
    fakes.clock.advance(60_000);
    await settle();
    expect(prototype.pulledIn).toBe(1);
  });

  it("still pulls, after the last save, when the Job stops while the pull waits (#77)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    prototype.newOnMain = ["chore: later merge"];
    const before = builder.turns.length;
    conductor().pullInMain();
    await settle();
    expect(prototype.pulledIn).toBe(0);

    conductor().stopJob({ purpose: "the watering screen", byOwner: true });
    await settle();

    expect(prototype.pulledIn).toBe(1);
    expect(builder.turns).toHaveLength(before);
    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events.slice(-1)).toEqual(["Pulled in main"]);
    expect(agentLines(engine)).toContain('Pulled main into "the watering screen".');
    // Nothing runs it a second time once the Job's quiet would have.
    fakes.clock.advance(120_000);
    await settle();
    expect(prototype.pulledIn).toBe(1);
  });

  it("says why when the rebase fails, and tells the Job so (#86)", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    fakes.prototypes.running()[0]!.pullFailing = "main conflicts with the prototype's branch riffbook/s1";
    const builder = jobFor(PROTOTYPE);
    builder.calls.turnEnded();
    const before = builder.turns.length;

    conductor().pullInMain();
    await settle();

    expect(builder.turns.slice(before)).toEqual([
      "Riffbook: the owner asked to pull in `main`, and Riffbook could not, so your prototype's branch is as it was. " +
        "Riffbook has told the owner; do not tell them to pull it in themselves. Why: main conflicts with the prototype's branch riffbook/s1",
    ]);
    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events).toContain(
      "Could not pull in main: main conflicts with the prototype's branch riffbook/s1",
    );
    expect(agentLines(engine)).toContain(
      'Could not pull main into "the watering screen": main conflicts with the prototype\'s branch riffbook/s1',
    );
  });

  it("waits until the Job's turns have ended, so it does not rebase what the Job is writing", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    // Its first turn, then the owner's words that asked for the pull, which it is sent too.
    engine.typedTurn("pull in main");
    expect(conductor().pullInMain()).toEqual({ ok: true });

    builder.calls.turnEnded();
    await settle();
    expect(prototype.pulledIn).toBe(0);
    expect(prototype.saved).toHaveLength(1);

    builder.calls.turnEnded();
    await settle();
    expect(prototype.pulledIn).toBe(1);
    // Its next turn, the news of the pull, does not pull again when it ends.
    builder.calls.turnEnded();
    await settle();
    expect(prototype.pulledIn).toBe(1);
  });

  it("is refused while no prototype runs", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });

    expect(conductor().pullInMain()).toEqual({
      ok: false,
      error: "No prototype is running, so there is no branch to pull main into.",
    });
    expect(fakes.prototypes.started).toEqual([]);
  });

  it("pulls main into no prototype that has stopped", async () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    made(fakes.prototypes.running()[0]!);
    await settle();
    const stopped = fakes.prototypes.running()[0]!;
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });

    expect(conductor().pullInMain()).toMatchObject({ ok: false });
    await settle();
    expect(stopped.pulledIn).toBe(0);
  });
});

describe("the Interviewer, while prototypes run (#109)", () => {
  const interviewerOf = (fakes: ReturnType<typeof setUp>["fakes"]) =>
    fakes.jobs.running().find((job) => job.spec.interviewer)!;

  it("is told with the owner's turn which prototypes run and how each stands, and that their own Jobs build them, not it", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the settings screen", byOwner: false });
    const [watering, settings] = fakes.prototypes.running();
    made(watering!);
    made(settings!);
    watering!.calls.ready("http://127.0.0.1:51234/");
    await settle();
    jobFor(PROTOTYPE).calls.finished("The watering screen is up.");

    engine.typedTurn("Finish the watering screen for now and say you are done");

    expect(interviewerOf(fakes).turns.at(-1)).toBe(
      "Finish the watering screen for now and say you are done\n\n" +
        "(Riffbook: the prototypes running in this Session, each built by a Job of its own, not by you:\n" +
        '- "the watering screen": its page shows in the Web view; no Job works on it now; it runs on until the owner stops it.\n' +
        '- "the settings screen": its page is not up yet; a prototype Job is building it now.\n' +
        "You have no prototype folder and need none: never say you build a prototype, or that you lack a folder to build one in.\n" +
        "When the owner asks for work on one, Riffbook starts or restarts its Job; you go on with the interview.)",
    );
  });

  it("is told nothing of prototypes while none runs", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("Also prototype the settings screen");

    expect(interviewerOf(fakes).turns.at(-1)).toBe("Also prototype the settings screen");
  });

  it("is told of them in the first turn of an Interviewer started while they run", () => {
    const { fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    conductor().switchInterviewer({ skill: GRILL_WITH_DOCS, line: "Let me grill that.", byOwner: false });

    const first = interviewerOf(fakes).turns[0]!;
    expect(first).toMatch(new RegExp(`^/${GRILL_WITH_DOCS} The conversation so far:\\n`));
    expect(first).toContain(
      '\n\n(Riffbook: the prototypes running in this Session, each built by a Job of its own, not by you:\n- "the watering screen": ',
    );
  });

  it("tells a prototype Interviewer of the other prototypes only, not that it has no folder", async () => {
    const { engine, fakes, conductor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });
    for (const prototype of fakes.prototypes.running()) made(prototype);
    await settle();

    engine.typedTurn("Make it greener");

    const told = interviewerOf(fakes).turns.at(-1)!;
    expect(told).toContain("(Riffbook: the other prototypes running in this Session");
    expect(told).toContain('- "the watering screen": ');
    expect(told).not.toContain('"interview the owner"');
    expect(told).not.toContain("You have no prototype folder");
  });
});
