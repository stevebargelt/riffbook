// Following the build, driven through the Session engine with scripted Jobs and a fake issue
// tracker (src/engine/fakes.ts): a Session whose sitting released Tickets is Building, its Build
// rows follow each Ticket on GitHub, and once every Ticket is completed the Spec is closed and the
// Session is Done.

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import type { BuildState } from "./adapters";
import { createFakeAdapters, FakeAppData, type FakeIssue } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import type { Screen } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const PLANTS = "/Users/owner/code/plants";
const SPEC = { title: "Plant reminders", body: "## Problem\n\nPlants die." };
const WATER = { title: "Remind me to water", body: "## What to build\n\nA daily reminder.", prototype: null };
const FEED = { title: "Remind me to feed", body: "## What to build\n\nA monthly reminder.", prototype: null };
/** 2026-12-09, 15:00 UTC. */
const START = Date.UTC(2026, 11, 9, 15);

function session(engine: SessionEngine): Extract<Screen, { kind: "session" }> {
  const { screen } = engine.viewModel();
  if (screen.kind !== "session") throw new Error(`No Session is open: the ${screen.kind} screen shows.`);
  return screen;
}

/** A Session in the plants Project whose Spec is #1, with Tickets #2 (water) and #3 (feed) released. */
async function withTickets(appData = new FakeAppData()) {
  const fakes = createFakeAdapters({ startAt: START, appData });
  fakes.projects.listed = [PLANTS];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
  engine.pickProject(PLANTS);
  engine.newSession();
  engine.typedTurn("A tiny app that reminds me to water my plants");
  const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
  const click = (kind: "spec" | "ticket") =>
    engine.confirm(session(engine).work.confirms.find((c) => c.kind === kind)!.id);
  interviewer.calls.writeSpec(SPEC);
  await click("spec");
  interviewer.calls.fileTicket(WATER);
  await click("ticket");
  interviewer.calls.fileTicket(FEED);
  await click("ticket");
  const id = session(engine).session.id;
  const issue = (number: number): FakeIssue => fakes.issues.issues.find((i) => i.number === number)!;
  const record = () => appData.sessions(PLANTS).find((s) => s.id === id)!;
  const home = () => {
    const { screen } = engine.viewModel();
    if (screen.kind !== "project") throw new Error(`The ${screen.kind} screen shows, not the Project home.`);
    return screen;
  };
  /** Both Tickets merged through their pull requests, and closed as completed. */
  const mergeBoth = () => {
    for (const [number, pull] of [
      [2, 10],
      [3, 11],
    ] as const) {
      issue(number).pulls = [
        { number: pull, url: `https://github.com/owner/plants/pull/${pull}`, draft: false, state: "merged" },
      ];
      issue(number).closedAs = "completed";
    }
  };
  return { engine, fakes, id, issue, record, home, mergeBoth, interviewer };
}

describe("a Session", () => {
  it("is Building once a sitting with Tickets released ends", async () => {
    const { engine, record, home, id } = await withTickets();
    expect(record().state).toBe("Talking");

    engine.showProjectHome();

    expect(record().state).toBe("Building");
    expect(home().sessions.find((s) => s.id === id)!.state).toBe("Building");
  });

  it("stays Talking when its sitting ends with no Ticket released", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    engine.pickProject(PLANTS);
    engine.newSession();
    engine.typedTurn("A tiny app that reminds me to water my plants");
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    interviewer.calls.writeSpec(SPEC);
    await engine.confirm(session(engine).work.confirms[0]!.id);
    interviewer.calls.fileTicket(WATER);
    // GitHub refuses the sub-issue: the Ticket is made but never released to the agent runner.
    fakes.issues.addSubIssue = () => Promise.reject(new Error("sub-issues are not enabled"));
    await engine.confirm(session(engine).work.confirms[0]!.id);

    engine.showProjectHome();

    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Talking");
  });

  it("is Building when a Ticket released as the owner left lands after they have gone", async () => {
    const { engine, fakes, interviewer, record } = await withTickets();
    interviewer.calls.fileTicket({ title: "Remind me to repot", body: "Yearly.", prototype: null });
    const filing = engine.confirm(session(engine).work.confirms[0]!.id);
    engine.showProjectHome();
    // That sitting had already released Tickets: it is Building; the late one joins them.
    await filing;
    expect(record().state).toBe("Building");
    expect(record().tickets!.map((t) => t.released)).toEqual([true, true, true]);
    expect(fakes.issues.issues.find((i) => i.number === 4)!.labels).toEqual(["ready-for-agent"]);
  });

  it("is Building when the only Ticket of its sitting is released after the owner left", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    engine.pickProject(PLANTS);
    engine.newSession();
    engine.typedTurn("A tiny app that reminds me to water my plants");
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    interviewer.calls.writeSpec(SPEC);
    await engine.confirm(session(engine).work.confirms[0]!.id);
    interviewer.calls.fileTicket(WATER);
    const filing = engine.confirm(session(engine).work.confirms[0]!.id);
    engine.showProjectHome();
    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Talking");
    let shown: Screen | undefined;
    engine.onViewModel((viewModel) => (shown = viewModel.screen));

    await filing;

    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Building");
    // The Project home showing says so at once, and lists it under Building now.
    expect(shown?.kind === "project" && shown.sessions[0]!.state).toBe("Building");
    expect(shown?.kind === "project" && shown.building.length).toBe(1);
  });

  it("kept before releases were, follows none of its Tickets and stays as it was", async () => {
    const appData = new FakeAppData();
    // A record written before releases were kept: its Ticket has no `released`.
    appData.saveSession({
      id: "4",
      projectPath: PLANTS,
      state: "Talking",
      startedAt: 500,
      playbook: "Discovery",
      jobs: [],
      spec: { number: 1, ...SPEC },
      tickets: [{ number: 2, title: WATER.title }],
      transcript: [],
    });
    const fakes = createFakeAdapters({ startAt: START, appData });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    engine.pickProject(PLANTS);
    engine.openSession("4");
    expect(session(engine).work.build).toEqual([]);
    expect(session(engine).work.tickets).toEqual([{ number: 2, title: WATER.title, held: null }]);

    engine.showProjectHome();

    expect(appData.sessions(PLANTS)[0]!.state).toBe("Talking");
    expect(await engine.checkBuild()).toEqual({ building: false, notices: [] });
  });

  it("returns to Talking when reopened while Building, and is Building again when that sitting ends", async () => {
    const { engine, record, id } = await withTickets();
    engine.showProjectHome();

    engine.openSession(id);
    expect(record().state).toBe("Talking");
    expect(session(engine).session).toMatchObject({ state: "Talking", readOnly: false });

    engine.showProjectHome();
    expect(record().state).toBe("Building");
  });

  it("is Done once every Ticket is completed: the Spec gets a summary of the merged pull requests and is closed", async () => {
    const { engine, fakes, issue, record, mergeBoth } = await withTickets();
    engine.showProjectHome();
    mergeBoth();

    expect(await engine.checkBuild()).toMatchObject({ building: false });

    expect(record().state).toBe("Done");
    expect(issue(1).closedAs).toBe("completed");
    expect(issue(1).comments.at(-1)).toBe(
      [
        "Built from Session 2026-12-09:",
        "",
        "- #2 Remind me to water: https://github.com/owner/plants/pull/10",
        "- #3 Remind me to feed: https://github.com/owner/plants/pull/11",
      ].join("\n"),
    );
    // The Spec is closed once, and checking again changes nothing.
    await engine.checkBuild();
    expect(fakes.issues.closed).toEqual([1]);
    expect(issue(1).comments.filter((c) => c.startsWith("Built"))).toHaveLength(1);
  });

  it("keeps its Spec open while any Ticket is not completed", async () => {
    const { engine, issue, record, mergeBoth } = await withTickets();
    engine.showProjectHome();
    mergeBoth();
    issue(3).closedAs = null;
    issue(3).pulls = [];

    expect(await engine.checkBuild()).toMatchObject({ building: true });
    expect(record().state).toBe("Building");
    expect(issue(1).closedAs).toBeNull();

    // A Ticket closed as not planned was never built: the Spec stays open for the owner.
    issue(3).closedAs = "not-planned";
    await engine.checkBuild();
    expect(record().state).toBe("Building");
    expect(issue(1).closedAs).toBeNull();
  });

  it("is never closed mid-sitting, even with every Ticket completed", async () => {
    const { engine, issue, record, mergeBoth } = await withTickets();
    mergeBoth();

    await engine.checkBuild();

    expect(record().state).toBe("Talking");
    expect(issue(1).closedAs).toBeNull();
    // Its Build rows still follow GitHub while the owner talks.
    expect(session(engine).work.build.map((row) => row.state)).toEqual(["merged", "merged"]);
  });

  it("is still followed while open, until each of its Tickets is completed", async () => {
    const { engine, issue, mergeBoth } = await withTickets();
    issue(2).labels = ["agent-working"];

    expect(await engine.checkBuild()).toMatchObject({ building: true });

    mergeBoth();
    expect(await engine.checkBuild()).toMatchObject({ building: false });
  });

  it("stays Building, and tries again on the next check, when GitHub refuses to close the Spec", async () => {
    const { engine, fakes, issue, record, mergeBoth } = await withTickets();
    engine.showProjectHome();
    mergeBoth();
    const close = fakes.issues.closeIssue.bind(fakes.issues);
    fakes.issues.closeIssue = () => Promise.reject(new Error("HTTP 502"));

    expect(await engine.checkBuild()).toMatchObject({ building: true });
    expect(record().state).toBe("Building");

    fakes.issues.closeIssue = close;
    await engine.checkBuild();
    expect(record().state).toBe("Done");
    // The summary was posted once, not again on the retry.
    expect(issue(1).comments.filter((c) => c.startsWith("Built"))).toHaveLength(1);
  });

  it("keeps each Ticket's last state when GitHub cannot be read", async () => {
    const { engine, fakes, issue, record } = await withTickets();
    engine.showProjectHome();
    issue(2).labels = ["ready-for-agent", "agent-working"];
    await engine.checkBuild();
    fakes.issues.failing = "HTTP 502";

    expect(await engine.checkBuild()).toMatchObject({ building: true });

    expect(record().tickets!.map((t) => t.build?.state)).toEqual(["agent working", "waiting"]);
  });
});

describe("the Build rows", () => {
  /** What one Ticket's row says once GitHub shows `change` on it. */
  async function rowFor(change: Partial<FakeIssue>) {
    const { engine, issue, id } = await withTickets();
    Object.assign(issue(2), change);
    await engine.checkBuild();
    engine.showProjectHome();
    engine.openSession(id);
    return session(engine).work.build[0]!;
  }
  const pull = (number: number, draft: boolean, state: "open" | "closed" | "merged") => ({
    number,
    url: `https://github.com/owner/plants/pull/${number}`,
    draft,
    state,
  });

  const cases: Array<[string, Partial<FakeIssue>, BuildState]> = [
    ["waiting: released, untouched", {}, "waiting"],
    ["agent working: agent-working", { labels: ["ready-for-agent", "agent-working"] }, "agent working"],
    [
      "draft PR: a draft pull request",
      { labels: ["agent-working"], pulls: [pull(9, true, "open")] },
      "draft PR",
    ],
    ["in review: a pull request out of draft", { pulls: [pull(9, false, "open")] }, "in review"],
    ["needs you: needs-owner", { labels: ["needs-owner"], pulls: [pull(9, false, "open")] }, "needs you"],
    ["parked: ready-for-human", { labels: ["ready-for-human"] }, "parked"],
    ["merged: a merged pull request", { pulls: [pull(9, false, "merged")] }, "merged"],
    ["merged: closed as completed", { closedAs: "completed" }, "merged"],
    ["waiting: a closed pull request is gone", { pulls: [pull(9, true, "closed")] }, "waiting"],
    [
      "parked: closed as not planned, even with a pull request merged",
      { closedAs: "not-planned", pulls: [pull(9, false, "merged")] },
      "parked",
    ],
  ];
  for (const [name, change, state] of cases) {
    it(`say ${name}`, async () => {
      expect((await rowFor(change)).state).toBe(state);
    });
  }

  it("link each Ticket on GitHub, and its live pull request", async () => {
    const { engine, issue, id } = await withTickets();
    issue(2).pulls = [pull(8, true, "closed"), pull(9, true, "open")];
    await engine.checkBuild();
    engine.showProjectHome();
    engine.openSession(id);

    expect(session(engine).work.build).toEqual([
      {
        number: 2,
        title: "Remind me to water",
        state: "draft PR",
        url: "https://github.com/owner/plants/issues/2",
        pullUrl: "https://github.com/owner/plants/pull/9",
      },
      {
        number: 3,
        title: "Remind me to feed",
        state: "waiting",
        url: "https://github.com/owner/plants/issues/3",
        pullUrl: null,
      },
    ]);
  });

  it("come with the Project's dev URL when its line in home's AGENTS.md names one", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS, "/Users/owner/code/ledger"];
    fakes.projects.devUrls = {
      [PLANTS]: "https://Plants-Dev.example.com",
      "/Users/owner/code/ledger": "javascript:alert(1)",
    };
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);

    engine.pickProject(PLANTS);
    engine.newSession();
    expect(session(engine).work.devUrl).toBe("https://plants-dev.example.com/");

    engine.showProjectHome();
    engine.showProjects();
    engine.pickProject("/Users/owner/code/ledger");
    engine.newSession();
    expect(session(engine).work.devUrl).toBeNull();
  });

  it("say waiting, unlinked, before GitHub is first read", async () => {
    const { engine } = await withTickets();
    expect(session(engine).work.build).toEqual([
      { number: 2, title: "Remind me to water", state: "waiting", url: null, pullUrl: null },
      { number: 3, title: "Remind me to feed", state: "waiting", url: null, pullUrl: null },
    ]);
  });

  it("are read for every Building Session of every Project, not only the open one", async () => {
    const appData = new FakeAppData();
    const { engine, issue, id } = await withTickets(appData);
    engine.showProjects();
    issue(2).labels = ["needs-owner"];

    await engine.checkBuild();

    expect(appData.sessions(PLANTS).find((s) => s.id === id)!.tickets![0]!.build?.state).toBe("needs you");
  });

  it("say nothing to check once no Session is Building", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    expect(await engine.checkBuild()).toMatchObject({ building: false });
  });
});

describe("Building now, on the Project home", () => {
  it("lists each Building Session with its Build rows, and drops it once it is Done", async () => {
    const { engine, issue, id, home, mergeBoth } = await withTickets();
    engine.showProjectHome();
    issue(2).labels = ["needs-owner"];
    await engine.checkBuild();

    expect(home().building).toEqual([
      {
        id,
        title: "A tiny app that reminds me to water my plants",
        rows: [
          {
            number: 2,
            title: WATER.title,
            state: "needs you",
            url: "https://github.com/owner/plants/issues/2",
            pullUrl: null,
          },
          {
            number: 3,
            title: FEED.title,
            state: "waiting",
            url: "https://github.com/owner/plants/issues/3",
            pullUrl: null,
          },
        ],
      },
    ]);

    issue(2).labels = [];
    mergeBoth();
    await engine.checkBuild();
    expect(home().building).toEqual([]);
  });

  it("lists no Session that is not Building", async () => {
    const { engine, id, home } = await withTickets();
    engine.showProjectHome();
    // A second Session, talked in and left with nothing released: Talking.
    engine.newSession();
    engine.typedTurn("Something else");
    engine.showProjectHome();

    expect(home().sessions.map((s) => s.state)).toEqual(["Talking", "Building"]);
    expect(home().building.map((b) => b.id)).toEqual([id]);
  });
});

describe("notifications", () => {
  const titles = (notices: Array<{ title: string; body: string }>) => notices.map((n) => n.title);

  it("fire once when a Ticket needs the owner, and once when one is parked", async () => {
    const { engine, issue } = await withTickets();
    engine.showProjectHome();
    issue(2).labels = ["needs-owner"];
    issue(3).labels = ["ready-for-human"];

    const first = await engine.checkBuild();
    expect(first.notices).toEqual([
      { title: "Ticket 2 needs you", body: "plants: Remind me to water" },
      { title: "Ticket 3 is parked", body: "plants: Remind me to feed" },
    ]);
    // Still so on the next check: nothing new to say.
    expect((await engine.checkBuild()).notices).toEqual([]);

    // Answered, then needing the owner again: that is news again.
    issue(2).labels = ["agent-working"];
    await engine.checkBuild();
    issue(2).labels = ["needs-owner"];
    expect(titles((await engine.checkBuild()).notices)).toEqual(["Ticket 2 needs you"]);
  });

  it("fire when every Ticket of the Spec has merged", async () => {
    const { engine, mergeBoth } = await withTickets();
    engine.showProjectHome();
    mergeBoth();

    expect((await engine.checkBuild()).notices).toEqual([
      { title: "Plant reminders is built", body: "plants: every Ticket has merged" },
    ]);
    expect((await engine.checkBuild()).notices).toEqual([]);
  });

  it("fire when every Ticket has merged even while the Session is open, and only once", async () => {
    const { engine, mergeBoth, record } = await withTickets();
    mergeBoth();

    expect(titles((await engine.checkBuild()).notices)).toEqual(["Plant reminders is built"]);
    expect(record().state).toBe("Talking");

    // Left: Done now, with nothing new to say.
    engine.showProjectHome();
    expect((await engine.checkBuild()).notices).toEqual([]);
    expect(record().state).toBe("Done");
  });

  it("fire when every Ticket has merged even while GitHub refuses to close the Spec", async () => {
    const { engine, fakes, mergeBoth, record } = await withTickets();
    engine.showProjectHome();
    mergeBoth();
    fakes.issues.closeIssue = () => Promise.reject(new Error("HTTP 502"));

    expect(titles((await engine.checkBuild()).notices)).toEqual(["Plant reminders is built"]);
    expect(record().state).toBe("Building");
  });

  it("fire on nothing else: a Ticket being worked on, drafted, reviewed or merged alone", async () => {
    const { engine, issue } = await withTickets();
    engine.showProjectHome();
    const pull = { number: 9, url: "https://github.com/owner/plants/pull/9" };
    const steps: Array<Partial<FakeIssue>> = [
      { labels: ["agent-working"] },
      { pulls: [{ ...pull, draft: true, state: "open" }] },
      { pulls: [{ ...pull, draft: false, state: "open" }] },
      { pulls: [{ ...pull, draft: false, state: "merged" }], closedAs: "completed" },
    ];
    for (const step of steps) {
      Object.assign(issue(2), step);
      expect((await engine.checkBuild()).notices).toEqual([]);
    }
  });
});
