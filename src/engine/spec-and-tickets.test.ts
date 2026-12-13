// The Spec and its Tickets, driven through the Session engine with scripted Jobs and a fake issue
// tracker (src/engine/fakes.ts): what is filed on GitHub, when, and that only the owner's
// on-screen confirm ever files or releases anything.

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters, FakeAppData } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import type { Screen } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const PLANTS = "/Users/owner/code/plants";
const SPEC = { title: "Plant reminders", body: "## Problem\n\nPlants die." };
const TICKET = { title: "Remind me to water", body: "## What to build\n\nA daily reminder." };
/** The Ticket as a Job proposes it: in no prototype's area. */
const PROPOSED = { ...TICKET, prototype: null };
/** 2026-12-09, 15:00 UTC. */
const START = Date.UTC(2026, 11, 9, 15);

function session(engine: SessionEngine): Extract<Screen, { kind: "session" }> {
  const { screen } = engine.viewModel();
  if (screen.kind !== "session") throw new Error(`No Session is open: the ${screen.kind} screen shows.`);
  return screen;
}

/** Lets GitHub calls the engine started on its own finish. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setUp(appData = new FakeAppData()) {
  const fakes = createFakeAdapters({ startAt: START, appData });
  fakes.projects.listed = [PLANTS];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
  engine.pickProject(PLANTS);
  engine.newSession();
  engine.typedTurn("A tiny app that reminds me to water my plants");
  const interviewer = () => fakes.jobs.running().find((job) => job.spec.interviewer)!;
  const confirms = () => session(engine).work.confirms;
  const issues = () => fakes.issues.issues;
  /** The owner clicks the confirm waiting for `kind`. */
  const click = (kind: "spec" | "ticket") => engine.confirm(confirms().find((c) => c.kind === kind)!.id);
  const agentLines = () =>
    session(engine)
      .interview.entries.filter((e) => e.speaker === "agent")
      .map((e) => e.text);
  return { engine, fakes, interviewer, confirms, issues, click, agentLines };
}

describe("the Spec", () => {
  it("is created as an issue in the Project's repo only when the owner confirms it on screen", async () => {
    const { engine, interviewer, confirms, issues, click } = setUp();

    expect(interviewer().calls.writeSpec(SPEC)).toEqual({ ok: true });
    expect(issues()).toEqual([]);
    expect(confirms()).toEqual([
      { id: expect.any(String) as unknown, kind: "spec", ...SPEC, prototype: null },
    ]);

    await click("spec");

    expect(issues()).toMatchObject([{ repo: PLANTS, number: 1, ...SPEC, labels: [], comments: [] }]);
    expect(confirms()).toEqual([]);
    expect(session(engine).work.spec).toEqual({ number: 1, ...SPEC });
  });

  it("is never filed by a spoken or typed yes", async () => {
    const { engine, fakes, interviewer, issues } = setUp();
    interviewer().calls.ask({
      spoken: "File the Spec now? I'd file it.",
      tag: "useful",
      recommended: "yes",
      longForm: "",
    });
    interviewer().calls.writeSpec(SPEC);

    engine.typedTurn("yes");
    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "Yes, file it." });
    fakes.clock.advance(1_500);
    await settle();

    expect(issues()).toEqual([]);
    expect(session(engine).work.spec).toBeNull();
  });

  it("is rewritten in place, with an update comment per rewrite, and never created twice", async () => {
    const { engine, interviewer, issues, click, confirms } = setUp();
    interviewer().calls.writeSpec(SPEC);
    await click("spec");

    interviewer().calls.writeSpec({ title: "Plant reminders", body: "## Problem\n\nPlants die. Often." });
    await settle();
    interviewer().calls.writeSpec({ title: "Plant reminders v1", body: "## Problem\n\nPlants die. Often." });
    await settle();

    expect(issues()).toHaveLength(1);
    expect(issues()[0]).toMatchObject({
      title: "Plant reminders v1",
      body: "## Problem\n\nPlants die. Often.",
      comments: ["Updated from Session 2026-12-09.", "Updated from Session 2026-12-09."],
    });
    expect(confirms()).toEqual([]);
    expect(session(engine).work.spec).toEqual({
      number: 1,
      title: "Plant reminders v1",
      body: "## Problem\n\nPlants die. Often.",
    });
  });

  it("puts one confirm on screen however often it is written before the owner clicks, showing the latest", async () => {
    const { interviewer, confirms, issues, click } = setUp();
    interviewer().calls.writeSpec(SPEC);
    interviewer().calls.writeSpec({ ...SPEC, body: "## Problem\n\nPlants die. Often." });

    expect(confirms()).toEqual([
      {
        id: expect.any(String) as unknown,
        kind: "spec",
        ...SPEC,
        body: "## Problem\n\nPlants die. Often.",
        prototype: null,
      },
    ]);
    await click("spec");
    expect(issues()).toHaveLength(1);
    expect(issues()[0]!.body).toBe("## Problem\n\nPlants die. Often.");
  });

  it("a rewrite written while the Spec is being created lands on it once it exists, not as a second Spec", async () => {
    const { interviewer, issues, click } = setUp();
    interviewer().calls.writeSpec(SPEC);
    const creating = click("spec");
    interviewer().calls.writeSpec({ ...SPEC, body: "Rewritten while creating." });
    await creating;
    await settle();

    expect(issues()).toHaveLength(1);
    expect(issues()[0]).toMatchObject({
      body: "Rewritten while creating.",
      comments: ["Updated from Session 2026-12-09."],
    });
  });

  it("offers its confirm again with the latest draft when creating it fails, never an older one", async () => {
    const { fakes, interviewer, confirms, issues, click } = setUp();
    interviewer().calls.writeSpec(SPEC);
    fakes.issues.failing = "GitHub is down";
    const creating = click("spec");
    interviewer().calls.writeSpec({ ...SPEC, body: "Newer." });
    await creating;
    await settle();
    expect(confirms()).toMatchObject([{ kind: "spec", body: "Newer." }]);

    fakes.issues.failing = null;
    interviewer().calls.writeSpec({ ...SPEC, body: "Newest." });
    await click("spec");
    await settle();

    expect(issues()).toHaveLength(1);
    expect(issues()[0]).toMatchObject({ body: "Newest.", comments: [] });
  });

  it("says a rewrite landed when only its update comment failed", async () => {
    const { engine, fakes, interviewer, issues, click } = setUp();
    interviewer().calls.writeSpec(SPEC);
    await click("spec");
    fakes.issues.comment = () => Promise.reject(new Error("comments are locked"));
    interviewer().calls.writeSpec({ ...SPEC, body: "Rewritten." });
    await settle();

    expect(issues()[0]!.body).toBe("Rewritten.");
    expect(session(engine).work.spec).toMatchObject({ body: "Rewritten." });
    expect(session(engine).interview.notice).toBe(
      "Updated the Spec (#1), but could not comment on it: comments are locked",
    );
  });

  it("stays the Session's one Spec when it is reopened in a later sitting", async () => {
    const appData = new FakeAppData();
    const { engine, interviewer, issues, click } = setUp(appData);
    interviewer().calls.writeSpec(SPEC);
    await click("spec");
    const id = session(engine).session.id;

    engine.showProjectHome();
    engine.openSession(id);
    engine.typedTurn("Let's keep going");
    interviewer().calls.writeSpec({ ...SPEC, body: "Second sitting." });
    await settle();

    expect(issues()).toHaveLength(1);
    expect(issues()[0]).toMatchObject({
      body: "Second sitting.",
      comments: ["Updated from Session 2026-12-09."],
    });
    expect(session(engine).work.spec).toMatchObject({ number: 1, body: "Second sitting." });
  });

  it("starts unfiled in a Session kept before Specs were, and is created once, on its confirm", async () => {
    const appData = new FakeAppData();
    // A record written before Specs and Tickets were kept: neither field is there.
    appData.saveSession({
      id: "4",
      projectPath: PLANTS,
      state: "Building",
      startedAt: 500,
      playbook: "Discovery",
      jobs: [],
      transcript: [{ id: "entry-1", speaker: "owner", text: "earlier", at: 500 }],
    });
    const fakes = createFakeAdapters({ startAt: START, appData });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    engine.pickProject(PLANTS);
    engine.openSession("4");
    expect(session(engine).work).toMatchObject({ spec: null, tickets: [], confirms: [] });

    engine.typedTurn("Carry on");
    fakes.jobs.running()[0]!.calls.writeSpec(SPEC);
    await engine.confirm(session(engine).work.confirms[0]!.id);

    expect(fakes.issues.issues).toHaveLength(1);
    expect(appData.sessions(PLANTS)[0]!.spec).toEqual({ number: 1, ...SPEC });
  });

  it("refuses a blank title or body", () => {
    const { interviewer, confirms } = setUp();
    expect(interviewer().calls.writeSpec({ title: " ", body: "x" })).toMatchObject({ ok: false });
    expect(interviewer().calls.writeSpec({ title: "x", body: "\n" })).toMatchObject({ ok: false });
    expect(confirms()).toEqual([]);
  });

  it("is not filed when the owner turns its confirm down", async () => {
    const { engine, interviewer, confirms, issues } = setUp();
    interviewer().calls.writeSpec(SPEC);
    engine.decline(confirms()[0]!.id);
    await settle();
    expect(confirms()).toEqual([]);
    expect(issues()).toEqual([]);
  });

  it("says in the Interview pane why GitHub refused it, and offers its confirm again", async () => {
    const { engine, fakes, interviewer, click, issues, confirms } = setUp();
    fakes.issues.failing = "HTTP 404: Not Found";
    interviewer().calls.writeSpec(SPEC);
    await click("spec");
    expect(issues()).toEqual([]);
    expect(session(engine).interview.notice).toBe("Could not create the Spec: HTTP 404: Not Found");
    expect(confirms()).toEqual([
      { id: expect.any(String) as unknown, kind: "spec", ...SPEC, prototype: null },
    ]);

    fakes.issues.failing = null;
    await click("spec");
    expect(issues()).toHaveLength(1);
  });
});

describe("Tickets", () => {
  /** A Session whose Spec is filed as #1. */
  async function withSpec() {
    const it = setUp();
    it.interviewer().calls.writeSpec(SPEC);
    await it.click("spec");
    return it;
  }

  it("are refused before the Spec is filed", () => {
    const { interviewer, confirms } = setUp();
    interviewer().calls.writeSpec(SPEC);
    expect(interviewer().calls.fileTicket(PROPOSED)).toMatchObject({
      ok: false,
      // It names the Job's real tool for writing the Spec (`spec`), so the Job can do as it says.
      error: expect.stringContaining("with the spec tool") as unknown,
    });
    expect(confirms().map((c) => c.kind)).toEqual(["spec"]);
  });

  it("are filed as sub-issues of the Spec, labelled ready-for-agent, only on the owner's on-screen confirm", async () => {
    const { engine, interviewer, confirms, issues, click } = await withSpec();

    expect(interviewer().calls.fileTicket(PROPOSED)).toEqual({ ok: true });
    engine.typedTurn("yes");
    await settle();
    expect(issues()).toHaveLength(1);
    expect(confirms()).toEqual([
      { id: expect.any(String) as unknown, kind: "ticket", ...TICKET, prototype: null },
    ]);

    await click("ticket");

    expect(issues()[1]).toMatchObject({ number: 2, ...TICKET, labels: ["ready-for-agent"] });
    expect(issues()[0]!.subIssues).toEqual([2]);
    expect(session(engine).work.tickets).toEqual([{ number: 2, title: TICKET.title, held: null }]);
  });

  it("a background Job's Ticket is filed under the same Spec", async () => {
    const { fakes, issues, click } = await withSpec();
    fakes.jobs
      .conductor()
      .calls.startJob({ skill: "mattpocock-skills:wayfinder", purpose: "slice Tickets", byOwner: false });
    const slicer = fakes.jobs.running().find((job) => job.spec.purpose === "slice Tickets")!;

    expect(slicer.calls.fileTicket(PROPOSED)).toEqual({ ok: true });
    await click("ticket");

    expect(issues()[0]!.subIssues).toEqual([2]);
  });

  it("is announced aloud at the gap after the owner's next turn, never after a silence", async () => {
    const { engine, fakes, interviewer, click, agentLines } = await withSpec();
    // The first turn has had its one line: the gap after it is closed.
    interviewer().calls.ask({
      spoken: "Daily or weekly? I'd say daily.",
      tag: "useful",
      recommended: "daily",
      longForm: "",
    });
    interviewer().calls.fileTicket(PROPOSED);
    await click("ticket");
    expect(agentLines()).not.toContain("Filed Ticket 2: Remind me to water.");

    fakes.speech.finish();
    engine.typedTurn("Good.");
    expect(agentLines()).toContain("Filed Ticket 2: Remind me to water.");
    expect(fakes.speech.spoken).toContain("Filed Ticket 2: Remind me to water.");
  });

  it("is not released when GitHub refuses to make it a sub-issue, and the Interview pane says why", async () => {
    const { engine, fakes, interviewer, click, issues } = await withSpec();
    interviewer().calls.fileTicket(PROPOSED);
    fakes.issues.addSubIssue = () => Promise.reject(new Error("sub-issues are not enabled"));
    await click("ticket");

    expect(issues()[1]!.labels).toEqual([]);
    // It was made on GitHub, so the Spec tab still lists it rather than losing track of it.
    expect(session(engine).work.tickets).toEqual([{ number: 2, title: "Remind me to water", held: null }]);
    expect(session(engine).work.confirms).toEqual([]);
    expect(session(engine).interview.notice).toBe(
      "Could not file the Ticket #2 (Remind me to water): sub-issues are not enabled",
    );
  });

  it("waiting on a confirm are dropped, unfiled, when the owner leaves the Session", async () => {
    const { engine, interviewer, issues } = await withSpec();
    interviewer().calls.fileTicket(PROPOSED);
    const id = session(engine).work.confirms[0]!.id;
    engine.showProjectHome();
    await engine.confirm(id);
    expect(issues()).toHaveLength(1);
  });

  it("and the Spec are kept in the Session's record in app data", async () => {
    const { engine, fakes, interviewer, click } = await withSpec();
    interviewer().calls.fileTicket(PROPOSED);
    await click("ticket");
    const kept = fakes.appData.sessions(PLANTS).find((s) => s.id === session(engine).session.id)!;
    expect(kept.spec).toEqual({ number: 1, ...SPEC });
    expect(kept.tickets).toEqual([{ number: 2, title: TICKET.title, released: true }]);
  });
});
