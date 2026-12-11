// Pointing: in pick mode the owner picks an element of the prototype, a Spec section or a Ticket,
// and a chip with what they picked goes with their next turn to the Jobs. Driven through the
// Session engine with scripted Jobs, a fake issue tracker and the fake prototype runner
// (src/engine/fakes.ts).

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import type { Screen } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const PROTOTYPE = "mattpocock-skills:prototype";
const PLANTS = "/Users/owner/code/plants";
const SPEC = {
  title: "Plant reminders",
  body: "Riffbook's Spec.\n\n## Problem\n\nPlants die.\n\n## Solution\n\nA daily reminder.\nAt 8am.",
};
const TICKET = { title: "Remind me to water", body: "## What to build\n\nA daily reminder." };
const ELEMENT = {
  loc: "src/App.tsx:12:7",
  selector: "main > button.water",
  html: '<button class="water">Water</button>',
  bounds: { x: 10, y: 20, width: 120, height: 32 },
};

function session(engine: SessionEngine): Extract<Screen, { kind: "session" }> {
  const { screen } = engine.viewModel();
  if (screen.kind !== "session") throw new Error(`No Session is open: the ${screen.kind} screen shows.`);
  return screen;
}

/** A Session open in ~/code/plants, its first turn sent, with its Spec and one Ticket filed. */
async function setUp(spec = SPEC) {
  const fakes = createFakeAdapters({ startAt: 1_000 });
  fakes.projects.listed = [PLANTS];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
  engine.pickProject(PLANTS);
  engine.newSession();
  engine.typedTurn("A tiny app that reminds me to water my plants");
  const interviewer = () => fakes.jobs.running().find((job) => job.spec.interviewer)!;
  const confirm = (kind: "spec" | "ticket") =>
    engine.confirm(session(engine).work.confirms.find((c) => c.kind === kind)!.id);
  interviewer().calls.writeSpec(spec);
  await confirm("spec");
  interviewer().calls.fileTicket({ ...TICKET, prototype: null });
  await confirm("ticket");
  const pointing = () => session(engine).interview.pointing;
  const lastTurn = (job: { turns: string[] }) => job.turns[job.turns.length - 1];
  return { engine, fakes, interviewer, pointing, lastTurn };
}

describe("pointing", () => {
  it("is off until the owner turns pick mode on, and off again when they turn it off", async () => {
    const { engine, pointing } = await setUp();
    expect(pointing()).toEqual({ picking: false, chip: null });

    engine.setPicking(true);
    expect(pointing().picking).toBe(true);
    engine.setPicking(false);
    expect(pointing().picking).toBe(false);
  });

  it("shows the Spec in sections the owner can pick, each under its heading", async () => {
    const { engine } = await setUp();

    expect(session(engine).work.specSections).toEqual([
      { heading: "Plant reminders", text: "Riffbook's Spec." },
      { heading: "Problem", text: "Plants die." },
      { heading: "Solution", text: "A daily reminder.\nAt 8am." },
    ]);
  });

  it("keeps a code block's # lines in its section, and picks the section clicked when two share a heading", async () => {
    const { engine, pointing } = await setUp({
      title: "Plant reminders",
      body: "## Notes\n\nFirst.\n\n```sh\n# water at 8am\npnpm dev\n```\n\n## Notes\n\nSecond.",
    });
    expect(session(engine).work.specSections).toEqual([
      { heading: "Notes", text: "First.\n\n```sh\n# water at 8am\npnpm dev\n```" },
      { heading: "Notes", text: "Second." },
    ]);

    engine.setPicking(true);
    engine.pick({ kind: "spec-section", index: 1, heading: "Notes" });

    expect(pointing().chip).toEqual({ kind: "spec-section", heading: "Notes", text: "Second." });
  });

  it("attaches a picked Spec section as a chip, which goes to every Job with the next turn, then clears", async () => {
    const { engine, fakes, interviewer, pointing, lastTurn } = await setUp();
    engine.setPicking(true);

    engine.pick({ kind: "spec-section", index: 2, heading: "Solution" });

    expect(pointing()).toEqual({
      picking: false,
      chip: { kind: "spec-section", heading: "Solution", text: "A daily reminder.\nAt 8am." },
    });
    engine.typedTurn("make this weekly");

    const pointed = 'The owner is pointing at the Spec\'s section "Solution":\nA daily reminder.\nAt 8am.';
    expect(lastTurn(interviewer())).toBe(`make this weekly\n\n(${pointed})`);
    expect(lastTurn(fakes.jobs.conductor())).toContain(`The owner's turn: make this weekly\n\n(${pointed})`);
    expect(pointing().chip).toBeNull();
    expect(session(engine).interview.entries.at(-1)).toMatchObject({
      speaker: "owner",
      text: "make this weekly",
      pick: { kind: "spec-section", heading: "Solution" },
    });
  });

  it("stays on its turn in the transcript a Job started later reads", async () => {
    const { engine, fakes } = await setUp();
    engine.setPicking(true);
    engine.pick({ kind: "ticket", number: 2 });
    engine.typedTurn("split this one");

    fakes.jobs.conductor().calls.startJob({ skill: PROTOTYPE, purpose: "the split", byOwner: false });
    fakes.prototypes
      .running()[0]!
      .calls.folder("/w/riffbook-s1/prototypes/the-split", "riffbook/s1", "/w/riffbook-s1");
    await new Promise<void>((resolve) => setImmediate(resolve));

    const started = fakes.jobs.started.at(-1)!;
    expect(started.turns[0]).toContain(
      "Owner: split this one (The owner is pointing at Ticket #2: Remind me to water.)",
    );
  });

  it("goes with a spoken turn as with a typed one", async () => {
    const { engine, fakes, interviewer, lastTurn } = await setUp();
    engine.setPicking(true);
    engine.pick({ kind: "ticket", number: 2 });

    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "Split this one." });
    fakes.clock.advance(1_500);

    expect(lastTurn(interviewer())).toBe(
      "Split this one.\n\n(The owner is pointing at Ticket #2: Remind me to water.)",
    );
  });

  it("attaches an element picked in a prototype, with its source, selector, HTML and bounds", async () => {
    const { engine, fakes, interviewer, pointing, lastTurn } = await setUp();
    fakes.jobs
      .conductor()
      .calls.startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    const prototype = fakes.prototypes.running()[0]!;
    prototype.calls.ready("http://127.0.0.1:5199/");
    engine.setPicking(true);

    prototype.calls.pick(ELEMENT);

    expect(pointing()).toEqual({
      picking: false,
      chip: { kind: "prototype", purpose: "the watering screen", ...ELEMENT },
    });
    engine.typedTurn("make this bigger");
    const pointed =
      "make this bigger\n\n(The owner is pointing at an element in the prototype for the watering screen: " +
      "src/App.tsx:12:7, selector `main > button.water`, at x 10, y 20, 120×32 px:\n" +
      '<button class="water">Water</button>)';
    // Then what Riffbook tells the Interviewer of the running prototypes (#109).
    const withNote = `${pointed}\n\n(Riffbook: the prototypes running`;
    expect(lastTurn(interviewer())!.slice(0, withNote.length)).toBe(withNote);
  });

  it("takes a pick only from the prototype the Web view shows", async () => {
    const { engine, fakes, pointing } = await setUp();
    const conductor = fakes.jobs.conductor();
    conductor.calls.startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });
    conductor.calls.startJob({ skill: PROTOTYPE, purpose: "the plant list", byOwner: false });
    const [watering, list] = fakes.prototypes.running();
    watering!.calls.ready("http://127.0.0.1:5199/");
    list!.calls.ready("http://127.0.0.1:5200/");
    engine.setPicking(true);

    list!.calls.pick(ELEMENT);
    expect(pointing()).toEqual({ picking: true, chip: null });

    engine.showPrototype("the plant list");
    list!.calls.pick(ELEMENT);
    expect(pointing().chip).toMatchObject({ kind: "prototype", purpose: "the plant list" });
  });

  it("takes no pick while pick mode is off, and none of a Spec section or Ticket that is not there", async () => {
    const { engine, fakes, pointing } = await setUp();
    fakes.jobs
      .conductor()
      .calls.startJob({ skill: PROTOTYPE, purpose: "the watering screen", byOwner: false });

    engine.pick({ kind: "ticket", number: 2 });
    fakes.prototypes.running()[0]!.calls.pick(ELEMENT);
    expect(pointing().chip).toBeNull();

    engine.setPicking(true);
    engine.pick({ kind: "ticket", number: 99 });
    engine.pick({ kind: "spec-section", index: 9, heading: "Nowhere" });
    engine.pick({ kind: "spec-section", index: 1, heading: "Solution" });
    expect(pointing()).toEqual({ picking: true, chip: null });
  });

  it("lets the owner drop the chip before they speak, and pick again to replace it", async () => {
    const { engine, interviewer, pointing, lastTurn } = await setUp();
    engine.setPicking(true);
    engine.pick({ kind: "ticket", number: 2 });
    engine.setPicking(true);
    engine.pick({ kind: "spec-section", index: 1, heading: "Problem" });
    expect(pointing().chip).toMatchObject({ kind: "spec-section", heading: "Problem" });

    engine.dropChip();
    engine.typedTurn("never mind");

    expect(pointing().chip).toBeNull();
    expect(lastTurn(interviewer())).toBe("never mind");
  });

  it("is dropped, mode and chip, when the owner leaves the Session", async () => {
    const { engine, pointing } = await setUp();
    engine.setPicking(true);
    engine.pick({ kind: "ticket", number: 2 });
    engine.setPicking(true);
    const id = session(engine).session.id;

    engine.showProjectHome();
    engine.openSession(id);

    expect(pointing()).toEqual({ picking: false, chip: null });
  });
});
