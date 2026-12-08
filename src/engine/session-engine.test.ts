import { describe, expect, it } from "vitest";
import { createSessionEngine } from "./session-engine";
import { createFakeAdapters } from "./fakes";
import type { ViewModel } from "./view-model";

function setUp(startAt = 1_000) {
  const fakes = createFakeAdapters({ startAt });
  const engine = createSessionEngine(fakes.adapters);
  return { engine, fakes };
}

describe("Session engine: typed turns", () => {
  it("starts with an empty Interview pane", () => {
    const { engine } = setUp();

    expect(engine.viewModel().interview.entries).toEqual([]);
  });

  it("shows a typed turn in the Interview pane as the owner's, stamped with the clock's time", () => {
    const { engine, fakes } = setUp(5_000);

    fakes.clock.advance(250);
    engine.typedTurn("Let's build a recipe app");

    expect(engine.viewModel().interview.entries).toEqual([
      { id: "turn-1", speaker: "owner", text: "Let's build a recipe app", at: 5_250 },
    ]);
  });

  it("keeps turns in the order they were typed", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("first");
    fakes.clock.advance(1_000);
    engine.typedTurn("second");

    const texts = engine.viewModel().interview.entries.map((e) => e.text);
    expect(texts).toEqual(["first", "second"]);
  });

  it("trims a typed turn and ignores one that is only whitespace", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("   \n ");
    engine.typedTurn("  hello  ");

    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual(["hello"]);
    expect(fakes.jobs.turns).toEqual(["hello"]);
  });

  it("sends a typed turn to the Jobs as a finished turn", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("What about offline mode?");

    expect(fakes.jobs.turns).toEqual(["What about offline mode?"]);
  });

  it("tells listeners the new view model after each turn, and stops once they unsubscribe", () => {
    const { engine } = setUp();
    const seen: ViewModel[] = [];
    const unsubscribe = engine.onViewModel((vm) => seen.push(vm));

    engine.typedTurn("one");
    unsubscribe();
    engine.typedTurn("two");

    expect(seen).toHaveLength(1);
    expect(seen[0]!.interview.entries.map((e) => e.text)).toEqual(["one"]);
  });

  it("gives out view models a listener cannot use to change the Session", () => {
    const { engine } = setUp();
    engine.typedTurn("one");

    const vm = engine.viewModel();
    (vm.interview.entries as unknown as unknown[]).push({ text: "forged" });

    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual(["one"]);
  });
});
