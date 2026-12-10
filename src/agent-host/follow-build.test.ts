// Following the build on a timer, through `followBuild`, with the Session engine driven by its
// fakes (src/engine/fakes.ts): the fake clock stands in for time, the fake issue tracker for GitHub.

import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import type { BuildNotice } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine } from "../engine/session-engine";
import { followBuild, OFTEN_MS, SELDOM_MS } from "./follow-build";

const PLANTS = "/Users/owner/code/plants";
const START = Date.UTC(2026, 11, 9, 15);

/** Lets every check that is due run to its end. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** The plants Project with a Session open whose Spec is #1 and whose Ticket #2 is released, followed. */
async function followed() {
  const fakes = createFakeAdapters({ startAt: START });
  fakes.projects.listed = [PLANTS];
  const engine = createSessionEngine(fakes.adapters, parsePlaybook(discovery));
  engine.pickProject(PLANTS);
  engine.newSession();
  engine.typedTurn("A tiny app that reminds me to water my plants");
  const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
  const confirmFirst = () => {
    const { screen } = engine.viewModel();
    if (screen.kind !== "session") throw new Error("no Session open");
    return engine.confirm(screen.work.confirms[0]!.id);
  };
  interviewer.calls.writeSpec({ title: "Plant reminders", body: "Plants die." });
  await confirmFirst();
  interviewer.calls.fileTicket({ title: "Remind me to water", body: "Daily.", prototype: null });
  await confirmFirst();

  let reads = 0;
  const readIssue = fakes.issues.readIssue.bind(fakes.issues);
  fakes.issues.readIssue = (repo, number) => {
    reads++;
    return readIssue(repo, number);
  };
  const notices: BuildNotice[] = [];
  const logged: string[] = [];
  const stop = followBuild({
    engine,
    clock: fakes.clock,
    notify: (notice) => notices.push(notice),
    log: (message) => logged.push(message),
  });
  await settle();
  const issue = (number: number) => fakes.issues.issues.find((i) => i.number === number)!;
  /** Moves the clock on, and lets any check it starts finish. */
  const advance = async (ms: number) => {
    fakes.clock.advance(ms);
    await settle();
  };
  return { engine, fakes, issue, notices, logged, stop, advance, reads: () => reads };
}

describe("following the build", () => {
  it("checks at once, then every minute while a Session is open", async () => {
    const { reads, advance } = await followed();
    expect(reads()).toBe(1);

    await advance(OFTEN_MS - 1);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2);
    await advance(OFTEN_MS);
    expect(reads()).toBe(3);
  });

  it("checks every minute on the Project home, and seldom on the picker", async () => {
    const { engine, reads, advance } = await followed();
    engine.showProjectHome();
    await advance(0);
    const onHome = reads();
    await advance(OFTEN_MS);
    expect(reads()).toBe(onHome + 1);

    engine.showProjects();
    // The check due now was set while the home showed; the one after it is a long way off.
    await advance(OFTEN_MS);
    const afterLeaving = reads();
    await advance(SELDOM_MS - 1);
    expect(reads()).toBe(afterLeaving);
    await advance(1);
    expect(reads()).toBe(afterLeaving + 1);
  });

  it("checks at once when the owner opens the Project home during a long wait", async () => {
    const { engine, reads, advance } = await followed();
    engine.showProjects();
    await advance(OFTEN_MS);
    const before = reads();

    engine.pickProject(PLANTS);
    await settle();

    expect(reads()).toBe(before + 1);
  });

  it("starts at once when a Ticket is released in the open Session after it had stopped", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, parsePlaybook(discovery));
    let reads = 0;
    const readIssue = fakes.issues.readIssue.bind(fakes.issues);
    fakes.issues.readIssue = (repo, number) => {
      reads++;
      return readIssue(repo, number);
    };
    followBuild({ engine, clock: fakes.clock, notify: () => {}, log: () => {} });
    await settle();
    engine.pickProject(PLANTS);
    engine.newSession();
    engine.typedTurn("A tiny app that reminds me to water my plants");
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    const confirmFirst = () => {
      const { screen } = engine.viewModel();
      if (screen.kind !== "session") throw new Error("no Session open");
      return engine.confirm(screen.work.confirms[0]!.id);
    };
    interviewer.calls.writeSpec({ title: "Plant reminders", body: "Plants die." });
    await confirmFirst();
    interviewer.calls.fileTicket({ title: "Remind me to water", body: "Daily.", prototype: null });
    await confirmFirst();
    await settle();

    // The owner is still in the Session: its Build tab follows the Ticket from now on.
    expect(reads).toBe(1);
    fakes.clock.advance(OFTEN_MS);
    await settle();
    expect(reads).toBe(2);

    // Left for the picker, not the Project home: the Session is Building and still followed, seldom.
    engine.showProjects();
    fakes.clock.advance(OFTEN_MS);
    await settle();
    expect(reads).toBe(3);
    fakes.clock.advance(SELDOM_MS);
    await settle();
    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Building");
    expect(reads).toBe(4);
  });

  it("passes on each notice a check finds, once", async () => {
    const { issue, notices, advance } = await followed();
    issue(2).labels = ["needs-owner"];

    await advance(OFTEN_MS);
    await advance(OFTEN_MS);

    expect(notices).toEqual([{ title: "Ticket 2 needs you", body: "plants: Remind me to water" }]);
  });

  it("stops once nothing is left to follow: the Spec closed and the Session Done", async () => {
    const { engine, fakes, issue, notices, reads, advance } = await followed();
    issue(2).pulls = [
      { number: 9, url: "https://github.com/owner/plants/pull/9", draft: false, state: "merged" },
    ];
    issue(2).closedAs = "completed";

    // Leaving the Session makes it Building and checks at once.
    engine.showProjectHome();
    await settle();
    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Done");
    expect(notices.map((n) => n.title)).toEqual(["Plant reminders is built"]);
    const done = reads();

    await advance(SELDOM_MS * 4);
    expect(reads()).toBe(done);
  });

  it("starts again when a Session becomes Building after it had stopped", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, parsePlaybook(discovery));
    let checks = 0;
    const checkBuild = engine.checkBuild.bind(engine);
    const counted = { ...engine, checkBuild: () => (checks++, checkBuild()) };
    followBuild({ engine: counted, clock: fakes.clock, notify: () => {}, log: () => {} });
    await settle();
    expect(checks).toBe(1);
    fakes.clock.advance(SELDOM_MS * 4);
    await settle();
    // Nothing to follow: no check was set.
    expect(checks).toBe(1);

    engine.pickProject(PLANTS);
    engine.newSession();
    engine.typedTurn("A tiny app that reminds me to water my plants");
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    interviewer.calls.writeSpec({ title: "Plant reminders", body: "Plants die." });
    const confirmFirst = () => {
      const { screen } = engine.viewModel();
      if (screen.kind !== "session") throw new Error("no Session open");
      return engine.confirm(screen.work.confirms[0]!.id);
    };
    await confirmFirst();
    interviewer.calls.fileTicket({ title: "Remind me to water", body: "Daily.", prototype: null });
    await confirmFirst();
    await settle();
    const beforeLeaving = checks;

    engine.showProjectHome();
    await settle();

    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Building");
    expect(checks).toBe(beforeLeaving + 1);
    fakes.clock.advance(OFTEN_MS);
    await settle();
    expect(checks).toBe(beforeLeaving + 2);
  });

  it("checks at once when a Ticket released as the owner left makes the Session Building on the Project home", async () => {
    const fakes = createFakeAdapters({ startAt: START });
    fakes.projects.listed = [PLANTS];
    const engine = createSessionEngine(fakes.adapters, parsePlaybook(discovery));
    engine.pickProject(PLANTS);
    engine.newSession();
    engine.typedTurn("A tiny app that reminds me to water my plants");
    const interviewer = fakes.jobs.running().find((job) => job.spec.interviewer)!;
    const confirmFirst = () => {
      const { screen } = engine.viewModel();
      if (screen.kind !== "session") throw new Error("no Session open");
      return engine.confirm(screen.work.confirms[0]!.id);
    };
    interviewer.calls.writeSpec({ title: "Plant reminders", body: "Plants die." });
    await confirmFirst();
    interviewer.calls.fileTicket({ title: "Remind me to water", body: "Daily.", prototype: null });
    let checks = 0;
    const checkBuild = engine.checkBuild.bind(engine);
    followBuild({
      engine: { ...engine, checkBuild: () => (checks++, checkBuild()) },
      clock: fakes.clock,
      notify: () => {},
      log: () => {},
    });
    // GitHub labels the Ticket ready-for-agent only when the test lets it.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const addLabels = fakes.issues.addLabels.bind(fakes.issues);
    fakes.issues.addLabels = async (...args) => {
      await released;
      return addLabels(...args);
    };
    const filing = confirmFirst();
    // Left with the Ticket not yet released: the Session is Talking, with nothing to follow.
    engine.showProjectHome();
    await settle();
    fakes.clock.advance(SELDOM_MS * 4);
    await settle();
    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Talking");
    const beforeRelease = checks;

    release();
    await filing;
    await settle();

    expect(fakes.appData.sessions(PLANTS)[0]!.state).toBe("Building");
    expect(checks).toBe(beforeRelease + 1);
  });

  it("keeps following when a check fails, and says why", async () => {
    const { engine, logged, advance, reads } = await followed();
    const checkBuild = engine.checkBuild.bind(engine);
    engine.checkBuild = () => Promise.reject(new Error("offline"));
    await advance(OFTEN_MS);
    engine.checkBuild = checkBuild;
    const before = reads();

    await advance(OFTEN_MS);

    expect(logged).toEqual(["Riffbook could not check the build: Error: offline"]);
    expect(reads()).toBe(before + 1);
  });

  it("checks no more once stopped", async () => {
    const { stop, reads, advance } = await followed();
    stop();
    await advance(SELDOM_MS * 4);
    expect(reads()).toBe(1);
  });
});
