// A prototype Job's prototype, driven through the Session engine with scripted Jobs, a scripted
// Conductor and the fake prototype runner (src/engine/fakes.ts).

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import type { Screen } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const PROTOTYPE = "mattpocock-skills:prototype";
const RESEARCH = "mattpocock-skills:research";
const PLANTS = "/Users/owner/code/plants";
const SPEC = { title: "Plant reminders", body: "## Problem\n\nPlants die." };
const WORKTREE = "/Users/owner/code/worktrees/plants/riffbook-s1";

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
      { purpose: "the watering screen", projectPath: PLANTS, sessionId },
    ]);
  });

  it("lets a prototype Job, and no other, write its prototype, in its own Session's worktree", () => {
    const { conductor, jobFor, sessionId } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    expect(jobFor(PROTOTYPE).spec.writesPrototypeOf).toEqual({ projectPath: PLANTS, sessionId });
    expect(jobFor(RESEARCH).spec.writesPrototypeOf).toBeNull();
  });

  it("lets a prototype Interviewer write its prototype too", () => {
    const { conductor, jobFor, sessionId } = setUp();
    conductor().switchInterviewer({ skill: PROTOTYPE, line: "Let me sketch that.", byOwner: false });

    expect(jobFor(PROTOTYPE).spec).toMatchObject({
      interviewer: true,
      writesPrototypeOf: { projectPath: PLANTS, sessionId },
    });
  });

  it("tells the prototype's Job the folder and branch to write it in, once they are made, with the Spec and what has merged into main (#37)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    fakes.issues.merged[PLANTS] = [
      { number: 3, title: "feat: plant list", url: "https://github.com/owner/plants/pull/3" },
      { number: 5, title: "feat: watering\n log", url: "https://github.com/owner/plants/pull/5" },
    ];
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const builder = jobFor(PROTOTYPE);
    const before = builder.turns.length;

    fakes.prototypes
      .running()[0]!
      .calls.folder("/Users/owner/code/worktrees/plants/riffbook-s1", "riffbook/s1");
    await settle();

    expect(builder.turns.slice(before)).toEqual([
      "Riffbook: write the prototype in /Users/owner/code/worktrees/plants/riffbook-s1, on branch riffbook/s1: " +
        "only that folder is yours to write in. You cannot run commands there, so only write its files; " +
        "Riffbook commits and pushes them at the end of each of your turns. " +
        "Once it runs, your screenshot tool shows it as the Web view does.\n\n" +
        "The branch started from `main` as it was fetched when Riffbook first made it. Merges that land while you work are not pulled in until the owner says to.\n\n" +
        "The Session has no Spec yet.\n\n" +
        "The pull requests merged into `main`, newest first:\n" +
        "- #5 feat: watering log (https://github.com/owner/plants/pull/5)\n" +
        "- #3 feat: plant list (https://github.com/owner/plants/pull/3)",
    ]);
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

    fakes.prototypes.running()[0]!.calls.folder(WORKTREE, "riffbook/s1");
    await settle();

    const told = jobFor(PROTOTYPE).turns.at(-1)!;
    expect(told).toContain("The Spec, #1: Plant reminders\n\n## Problem\n\nPlants die.");
    expect(told).toContain("No pull requests are merged into `main` yet.");
  });

  it("says so when GitHub cannot list what has merged into main, and still tells the Job where to write (#37)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    fakes.issues.failing = "gh: not logged in";
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    fakes.prototypes.running()[0]!.calls.folder(WORKTREE, "riffbook/s1");
    await settle();

    const told = jobFor(PROTOTYPE).turns.at(-1)!;
    expect(told).toMatch(/^Riffbook: write the prototype in /);
    expect(told).toContain("Riffbook could not read the pull requests merged into `main`: gh: not logged in");
  });

  it("tells the Job of an error only after it is told where to write (#37)", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const builder = jobFor(PROTOTYPE);
    const before = builder.turns.length;
    const prototype = fakes.prototypes.running()[0]!;

    prototype.calls.folder(WORKTREE, "riffbook/s1");
    prototype.calls.error("vite: boom");
    await settle();

    expect(builder.turns.slice(before).map((t) => t.split(" ")[0])).toEqual(["Riffbook:", "Your"]);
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
      { purpose: "the watering screen", url: "http://127.0.0.1:51234/" },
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
      { purpose: "the watering screen", url: "http://127.0.0.1:51234/" },
    ]);
  });

  it("sends a build or runtime error to the Job building the prototype, and to no other", async () => {
    const { fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: RESEARCH, purpose: "plant watering apps", byOwner: false });
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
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
    conductor().stopJob({ purpose: "the watering screen", byOwner: false });
    const turns = builder.turns.length;

    prototype.calls.ready("http://127.0.0.1:51234/");
    prototype.calls.folder("/Users/owner/code/worktrees/plants/riffbook-s1", "riffbook/s1");
    prototype.calls.error("late error");
    await settle();

    expect(session(engine).web.prototypes).toEqual([]);
    expect(builder.turns).toHaveLength(turns);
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
    fakes.prototypes.running().at(-1)!.calls.folder(WORKTREE, branch);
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

describe('"pull in main" (#37)', () => {
  const agentLines = (engine: SessionEngine) =>
    session(engine)
      .interview.entries.filter((e) => e.speaker === "agent")
      .map((e) => e.text);

  it("rebases the running prototype onto main, tells its Job what has merged, and tells the owner", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;
    const builder = jobFor(PROTOTYPE);
    const before = builder.turns.length;
    fakes.issues.merged[PLANTS] = [
      { number: 8, title: "feat: reminders", url: "https://github.com/owner/plants/pull/8" },
    ];

    expect(conductor().pullInMain()).toEqual({ ok: true });
    await settle();
    expect(prototype.pulledIn).toBe(0);
    builder.calls.turnEnded();
    await settle();

    expect(prototype.pulledIn).toBe(1);
    expect(builder.turns.slice(before)).toEqual([
      "Riffbook: the owner pulled in `main`: your prototype's branch is rebased onto `main` as it was just fetched, " +
        "so files outside your prototype folder may have changed.\n\n" +
        "The Session has no Spec yet.\n\n" +
        "The pull requests merged into `main`, newest first:\n" +
        "- #8 feat: reminders (https://github.com/owner/plants/pull/8)",
    ]);
    const activity = session(engine).work.activity.find((j) => j.purpose === "the watering screen")!;
    expect(activity.events).toEqual(expect.arrayContaining(["Pulling in main", "Pulled in main"]));
    expect(agentLines(engine)).toContain('Pulled main into "the watering screen".');
    expect(session(engine).work.decisions.map((d) => d.text)).toEqual(["Pull in main"]);
  });

  it("says why when the rebase fails, and leaves the Job untold", async () => {
    const { engine, fakes, conductor, jobFor } = setUp();
    conductor().startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    fakes.prototypes.running()[0]!.pullFailing = "main conflicts with the prototype's branch riffbook/s1";
    const builder = jobFor(PROTOTYPE);
    builder.calls.turnEnded();
    const before = builder.turns.length;

    conductor().pullInMain();
    await settle();

    expect(builder.turns).toHaveLength(before);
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
    const stopped = fakes.prototypes.running()[0]!;
    conductor().stopJob({ purpose: "the watering screen", byOwner: true });

    expect(conductor().pullInMain()).toMatchObject({ ok: false });
    await settle();
    expect(stopped.pulledIn).toBe(0);
  });
});
