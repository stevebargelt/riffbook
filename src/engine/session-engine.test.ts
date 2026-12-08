import { describe, expect, it } from "vitest";
import type { AskedQuestion, QuestionTag } from "./adapters";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import { createFakeAdapters } from "./fakes";
import type { ViewModel } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);

function setUp(startAt = 1_000) {
  const fakes = createFakeAdapters({ startAt });
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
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
      { id: "entry-1", speaker: "owner", text: "Let's build a recipe app", at: 5_250 },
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
    expect(fakes.jobs.started).toHaveLength(1);
    expect(fakes.jobs.started[0]!.turns).toEqual(["/mattpocock-skills:grilling hello"]);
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

function question(spoken: string, tag: QuestionTag = "useful"): AskedQuestion {
  return { spoken, tag, recommended: `${spoken} (recommended)`, longForm: `Why: ${spoken}` };
}

const queued = (engine: SessionEngine) => engine.viewModel().work.questions.queued.map((q) => q.spoken);
const asked = (engine: SessionEngine) => engine.viewModel().work.questions.asked.map((q) => q.spoken);
const agentLines = (engine: SessionEngine) =>
  engine
    .viewModel()
    .interview.entries.filter((e) => e.speaker === "agent")
    .map((e) => e.text);

describe("Session engine: the Interviewer", () => {
  it("starts no Job until the owner's first turn", () => {
    const { fakes } = setUp();

    expect(fakes.jobs.started).toEqual([]);
  });

  it("starts one grilling Interviewer on the first typed turn, opened with the Skill and that turn", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("A tiny app that reminds me to water my plants");

    expect(fakes.jobs.started).toHaveLength(1);
    const [job] = fakes.jobs.started;
    expect(job!.spec).toEqual({
      skill: "mattpocock-skills:grilling",
      purpose: "interview the owner",
      interviewer: true,
    });
    expect(job!.turns).toEqual(["/mattpocock-skills:grilling A tiny app that reminds me to water my plants"]);
  });

  it("sends each later typed turn to the same Interviewer as a turn-starting message", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("first");
    engine.typedTurn("What about offline mode?");

    expect(fakes.jobs.started).toHaveLength(1);
    expect(fakes.jobs.started[0]!.turns).toEqual([
      "/mattpocock-skills:grilling first",
      "What about offline mode?",
    ]);
  });

  it("streams the Interviewer's text into the Work pane", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;

    calls.text("## Decisions");
    calls.text(" so far");

    expect(engine.viewModel().work.activity[0]!.text).toBe("## Decisions so far");
  });
});

describe("Session engine: the question queue", () => {
  it("shows each question in the Questions tab with its tag, recommended answer and long form", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("Who is it for?")); // asked at once: the owner's turn is owed a line

    const { id } = calls.ask({
      spoken: "Should it work offline? I'd say yes.",
      tag: "blocking",
      recommended: "Yes",
      longForm: "Offline changes how sync works.",
    });

    expect(engine.viewModel().work.questions.queued).toEqual([
      {
        id,
        spoken: "Should it work offline? I'd say yes.",
        tag: "blocking",
        recommended: "Yes",
        longForm: "Offline changes how sync works.",
      },
    ]);
  });

  it("orders the queue blocking, then useful, then nice-to-know, oldest first within each tag", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("first asked", "nice-to-know")); // asked at once

    calls.ask(question("nice 1", "nice-to-know"));
    calls.ask(question("useful 1", "useful"));
    calls.ask(question("blocking 1", "blocking"));
    calls.ask(question("nice 2", "nice-to-know"));
    calls.ask(question("blocking 2", "blocking"));
    calls.ask(question("useful 2", "useful"));

    expect(queued(engine)).toEqual(["blocking 1", "blocking 2", "useful 1", "useful 2", "nice 1", "nice 2"]);
  });

  it("gives each question its own id", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;

    const ids = [calls.ask(question("a")).id, calls.ask(question("b")).id, calls.ask(question("c")).id];

    expect(new Set(ids).size).toBe(3);
  });
});

describe("Session engine: one question shown per owner turn (voice muted)", () => {
  it("shows the first question asked after a turn in the Interview pane at once, and only that one", () => {
    const { engine, fakes } = setUp(2_000);
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;

    fakes.clock.advance(4_000);
    calls.ask(question("Who is it for?", "useful"));
    calls.ask(question("Must it work offline?", "blocking"));

    expect(engine.viewModel().interview.entries.at(-1)).toMatchObject({
      speaker: "agent",
      text: "Who is it for?",
      at: 6_000,
    });
    expect(agentLines(engine)).toEqual(["Who is it for?"]);
    expect(asked(engine)).toEqual(["Who is it for?"]);
    expect(queued(engine)).toEqual(["Must it work offline?"]);
  });

  it("shows the top of the queue at the gap after the owner's next turn", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("Who is it for?"));
    calls.ask(question("nice", "nice-to-know"));
    calls.ask(question("Must it work offline?", "blocking"));

    engine.typedTurn("Just me");

    expect(agentLines(engine)).toEqual(["Who is it for?", "Must it work offline?"]);
    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual([
      "hi",
      "Who is it for?",
      "Just me",
      "Must it work offline?",
    ]);
    expect(queued(engine)).toEqual(["nice"]);
  });

  it("shows nothing between turns, however many questions arrive", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("one"));

    for (const spoken of ["two", "three", "four"]) calls.ask(question(spoken, "blocking"));
    fakes.clock.advance(60_000);

    expect(agentLines(engine)).toEqual(["one"]);
  });

  it("shows a reply at once, and it is the line the turn was owed", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("Who is it for?"));
    calls.ask(question("Offline?"));

    engine.typedTurn("What's a PWA?");
    // the turn's line went to "Offline?"; a reply is a direct answer and shows anyway
    calls.reply("An installable web app.");
    calls.ask(question("Later"));

    expect(agentLines(engine)).toEqual(["Who is it for?", "Offline?", "An installable web app."]);
    expect(queued(engine)).toEqual(["Later"]);
  });

  it("does not show a question after a reply has answered the turn", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("What's grilling?");
    const { calls } = fakes.jobs.started[0]!;

    calls.reply("I ask questions until the idea is sharp.");
    calls.ask(question("What's the idea?"));

    expect(agentLines(engine)).toEqual(["I ask questions until the idea is sharp."]);
    expect(queued(engine)).toEqual(["What's the idea?"]);
  });
});

describe("Session engine: only the asking Job resolves its questions", () => {
  it("lets a Job drop its own question, waiting or already asked, for any reason", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    const first = calls.ask(question("asked one"));
    const second = calls.ask(question("waiting one"));
    const third = calls.ask(question("to rewrite"));

    expect(calls.drop(first.id, "answered")).toEqual({ ok: true });
    expect(calls.drop(second.id, "stale")).toEqual({ ok: true });
    expect(calls.drop(third.id, "rewritten")).toEqual({ ok: true });
    calls.ask(question("rewritten"));

    expect(asked(engine)).toEqual([]);
    expect(queued(engine)).toEqual(["rewritten"]);
  });

  it("refuses an id that is not one of the Job's open questions", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    const { id } = calls.ask(question("asked"));
    calls.drop(id, "answered");

    expect(calls.drop(id, "answered")).toMatchObject({ ok: false });
    expect(calls.drop("q-nonsense", "stale")).toMatchObject({ ok: false });
  });

  it("refuses a Job that drops another Job's question, leaving it in the queue", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const oldJob = fakes.jobs.started[0]!;
    oldJob.calls.failed({ kind: "error", message: "the process exited" });
    engine.typedTurn("let's go again");
    const newJob = fakes.jobs.started[1]!;
    const { id } = newJob.calls.ask(question("Who is it for?"));
    newJob.calls.ask(question("Offline?"));
    const queuedId = engine.viewModel().work.questions.queued[0]!.id;

    // The old Job's subprocess finishes a tool call after it was replaced.
    expect(oldJob.calls.drop(id, "answered")).toMatchObject({ ok: false });
    expect(oldJob.calls.drop(queuedId, "rewritten")).toMatchObject({ ok: false });

    expect(asked(engine)).toEqual(["Who is it for?"]);
    expect(queued(engine)).toEqual(["Offline?"]);
  });

  it("ignores everything a Job says after it has failed", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.failed({ kind: "error", message: "the process exited" });

    calls.ask(question("late"));
    calls.reply("late reply");
    calls.text("late text");

    expect(agentLines(engine)).toEqual([]);
    expect(queued(engine)).toEqual([]);
    expect(engine.viewModel().work.activity[0]!.text).toBe("");
  });
});

describe("Session engine: when the Interviewer fails", () => {
  it("tells the owner to run `claude auth login` when there is no Claude login", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");

    fakes.jobs.started[0]!.calls.failed({ kind: "not-logged-in" });

    expect(engine.viewModel().interview.notice).toContain("claude auth login");
    expect(fakes.jobs.started[0]!.closed).toBe(true);
  });

  it("shows why it stopped, closes it, and starts a fresh Interviewer on the next turn", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    fakes.jobs.started[0]!.calls.ask(question("Who is it for?"));

    fakes.jobs.started[0]!.calls.failed({ kind: "error", message: "the process exited" });

    expect(engine.viewModel().interview.notice).toContain("the process exited");
    expect(fakes.jobs.started[0]!.closed).toBe(true);
    expect(engine.viewModel().work.questions).toEqual({ asked: [], queued: [] });

    engine.typedTurn("try again");

    expect(engine.viewModel().interview.notice).toBeNull();
    expect(fakes.jobs.running()).toHaveLength(1);
    expect(fakes.jobs.started[1]!.turns).toEqual(["/mattpocock-skills:grilling try again"]);
  });

  it("tells view-model listeners about the Interviewer's questions, replies, text and failure", () => {
    const { engine, fakes } = setUp();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    const seen: ViewModel[] = [];
    engine.onViewModel((vm) => seen.push(vm));

    calls.ask(question("one"));
    calls.reply("two");
    calls.text("three");
    calls.failed({ kind: "not-logged-in" });

    expect(seen).toHaveLength(4);
    expect(seen.at(-1)).toEqual(engine.viewModel());
  });
});
