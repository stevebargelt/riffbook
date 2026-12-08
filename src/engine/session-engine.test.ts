import { describe, expect, it } from "vitest";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import { createFakeAdapters, FakeAppData } from "./fakes";
import type { Screen, ViewModel } from "./view-model";

const RECIPES = "/Users/owner/code/recipes";
const LEDGER = "/Users/owner/code/ledger";
const ELSEWHERE = "/Volumes/work/side-project";

function setUp(options: { startAt?: number; appData?: FakeAppData; folders?: string[] } = {}) {
  const fakes = createFakeAdapters({ startAt: options.startAt ?? 1_000, appData: options.appData });
  fakes.projects.repos = [RECIPES, LEDGER];
  fakes.projects.folders = options.folders ?? [];
  const engine = createSessionEngine(fakes.adapters);
  return { engine, fakes };
}

function screen<K extends Screen["kind"]>(engine: SessionEngine, kind: K): Extract<Screen, { kind: K }> {
  const current = engine.viewModel().screen;
  expect(current.kind).toBe(kind);
  return current as Extract<Screen, { kind: K }>;
}

const entries = (engine: SessionEngine) => screen(engine, "session").interview.entries;

/** Picks the Project and starts a new Session in it. */
function startSession(engine: SessionEngine, projectPath = RECIPES) {
  engine.pickProject(projectPath);
  engine.newSession();
  return screen(engine, "session").session.id;
}

describe("Session engine: the Project picker", () => {
  it("opens on the picker, listing the git repos under ~/code by name", () => {
    const { engine } = setUp();

    expect(screen(engine, "projects").projects).toEqual([
      { name: "ledger", path: LEDGER },
      { name: "recipes", path: RECIPES },
    ]);
  });

  it('accepts a folder from "Add folder…", lists it, and opens its Project home', async () => {
    const { engine, fakes } = setUp();
    fakes.projects.folders = [ELSEWHERE];
    fakes.projects.choices = [ELSEWHERE];

    await engine.addFolder();

    expect(screen(engine, "project").project).toEqual({ name: "side-project", path: ELSEWHERE });
    engine.showProjects();
    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES, ELSEWHERE]);
  });

  it("keeps an added folder in the list after Riffbook is closed and reopened", async () => {
    const appData = new FakeAppData();
    const first = setUp({ appData });
    first.fakes.projects.folders = [ELSEWHERE];
    first.fakes.projects.choices = [ELSEWHERE];
    await first.engine.addFolder();

    const { engine } = setUp({ appData, folders: [ELSEWHERE] });

    expect(screen(engine, "projects").projects.map((p) => p.path)).toContain(ELSEWHERE);
  });

  it("adds a folder chosen after the owner has moved on, without pulling them out of their Session", async () => {
    const { engine, fakes } = setUp();
    fakes.projects.folders = [ELSEWHERE];
    fakes.projects.choices = [ELSEWHERE];

    const adding = engine.addFolder();
    const id = startSession(engine, RECIPES);
    await adding;

    expect(screen(engine, "session").session.id).toBe(id);
    expect(screen(engine, "session").project.path).toBe(RECIPES);
    engine.showProjects();
    expect(screen(engine, "projects").projects.map((p) => p.path)).toContain(ELSEWHERE);
  });

  it("takes a chosen folder with a trailing slash as the same Project, and refuses a relative path", async () => {
    const { engine, fakes } = setUp();
    fakes.projects.folders = [ELSEWHERE];
    fakes.projects.choices = [`${ELSEWHERE}/`, "side-project"];

    await engine.addFolder();
    expect(screen(engine, "project").project.path).toBe(ELSEWHERE);
    engine.showProjects();
    await engine.addFolder();

    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES, ELSEWHERE]);
  });

  it("stays on the picker when the owner cancels the folder dialog", async () => {
    const { engine, fakes } = setUp();
    fakes.projects.choices = [undefined];

    await engine.addFolder();

    expect(screen(engine, "projects").projects).toHaveLength(2);
  });

  it("lists a folder once when it is added again, or is already a repo under ~/code", async () => {
    const { engine, fakes } = setUp();
    fakes.projects.folders = [ELSEWHERE];
    fakes.projects.choices = [ELSEWHERE, ELSEWHERE, RECIPES];

    await engine.addFolder();
    await engine.addFolder();
    await engine.addFolder();
    engine.showProjects();

    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES, ELSEWHERE]);
  });

  it("drops an added folder that is gone from disk", () => {
    const appData = new FakeAppData();
    appData.setAddedFolders([ELSEWHERE]);

    const { engine } = setUp({ appData });

    expect(screen(engine, "projects").projects.map((p) => p.path)).not.toContain(ELSEWHERE);
  });

  it("ignores a pick of a path that is not in the list", () => {
    const { engine } = setUp();

    engine.pickProject("/etc");

    expect(engine.viewModel().screen.kind).toBe("projects");
  });
});

describe("Session engine: creating a Session", () => {
  it("opens an empty Project home for a picked Project", () => {
    const { engine } = setUp();

    engine.pickProject(RECIPES);

    expect(screen(engine, "project")).toEqual({
      kind: "project",
      project: { name: "recipes", path: RECIPES },
      sessions: [],
    });
  });

  it("starts a Session in the picked Project, Talking, with an empty transcript", () => {
    const { engine } = setUp({ startAt: 7_000 });

    engine.pickProject(RECIPES);
    engine.newSession();

    expect(screen(engine, "session")).toEqual({
      kind: "session",
      project: { name: "recipes", path: RECIPES },
      session: { id: "1", title: "New Session", state: "Talking", startedAt: 7_000, readOnly: false },
      interview: { entries: [] },
    });
  });

  it("cannot start a Session before a Project is picked", () => {
    const { engine } = setUp();

    engine.newSession();

    expect(engine.viewModel().screen.kind).toBe("projects");
  });

  it("keeps the Session's record in app data under its Project: the Discovery Playbook, no Jobs yet", () => {
    const { engine, fakes } = setUp({ startAt: 7_000 });

    startSession(engine, RECIPES);

    expect(fakes.appData.sessions(RECIPES)).toEqual([
      {
        id: "1",
        projectPath: RECIPES,
        state: "Talking",
        startedAt: 7_000,
        playbook: "Discovery",
        jobs: [],
        transcript: [],
      },
    ]);
    expect(fakes.appData.sessions(LEDGER)).toEqual([]);
  });

  it("lists the Project's Sessions on its home, newest first, titled by their first turn", () => {
    const { engine, fakes } = setUp();
    startSession(engine);
    engine.typedTurn("Let's add meal planning to the recipe app, with a weekly view");
    engine.showProjectHome();
    fakes.clock.advance(60_000);
    engine.newSession();
    engine.showProjectHome();

    expect(screen(engine, "project").sessions).toEqual([
      { id: "2", title: "New Session", state: "Talking", startedAt: 61_000 },
      {
        id: "1",
        title: "Let's add meal planning to the recipe app, with a weekly…",
        state: "Talking",
        startedAt: 1_000,
      },
    ]);
  });
});

describe("Session engine: a Session can't change Project", () => {
  it("keeps a started Session in its Project when the owner picks another", () => {
    const { engine, fakes } = setUp();
    const id = startSession(engine, RECIPES);
    engine.typedTurn("about recipes");

    engine.showProjects();
    engine.pickProject(LEDGER);
    expect(screen(engine, "project").sessions).toEqual([]);
    engine.openSession(id);

    expect(engine.viewModel().screen.kind).toBe("project");
    expect(fakes.appData.sessions(LEDGER)).toEqual([]);
    expect(fakes.appData.sessions(RECIPES).map((s) => s.transcript.length)).toEqual([1]);
  });

  it("numbers Sessions per Project, so one Project's Session never stands for another's", () => {
    const { engine } = setUp();
    startSession(engine, RECIPES);
    engine.typedTurn("recipes talk");

    engine.showProjects();
    startSession(engine, LEDGER);
    engine.typedTurn("ledger talk");
    engine.showProjects();
    engine.pickProject(RECIPES);
    engine.openSession("1");

    expect(screen(engine, "session").project.path).toBe(RECIPES);
    expect(entries(engine).map((e) => e.text)).toEqual(["recipes talk"]);
  });
});

describe("Session engine: the Talking state", () => {
  it("is Talking while its sitting is open", () => {
    const { engine } = setUp();

    startSession(engine);

    expect(screen(engine, "session").session.state).toBe("Talking");
  });

  it("returns a Building Session to Talking when the owner reopens it, and keeps it so", () => {
    const appData = new FakeAppData();
    appData.saveSession({
      id: "4",
      projectPath: RECIPES,
      state: "Building",
      startedAt: 500,
      playbook: "Discovery",
      jobs: [],
      transcript: [{ id: "turn-1", speaker: "owner", text: "earlier", at: 500 }],
    });
    const { engine } = setUp({ appData });

    engine.pickProject(RECIPES);
    engine.openSession("4");

    expect(screen(engine, "session").session).toMatchObject({ state: "Talking", readOnly: false });
    expect(entries(engine).map((e) => e.text)).toEqual(["earlier"]);
    expect(appData.sessions(RECIPES)[0]!.state).toBe("Talking");
  });

  it("opens a Done Session to read: its transcript shows, it stays Done, and typed turns are ignored", () => {
    const appData = new FakeAppData();
    appData.saveSession({
      id: "2",
      projectPath: RECIPES,
      state: "Done",
      startedAt: 500,
      playbook: "Discovery",
      jobs: [],
      transcript: [{ id: "turn-1", speaker: "owner", text: "why we chose SQLite", at: 500 }],
    });
    const { engine, fakes } = setUp({ appData });
    engine.pickProject(RECIPES);

    engine.openSession("2");
    engine.typedTurn("one more thing");

    expect(screen(engine, "session").session).toMatchObject({ state: "Done", readOnly: true });
    expect(entries(engine).map((e) => e.text)).toEqual(["why we chose SQLite"]);
    expect(fakes.jobs.turns).toEqual([]);
    expect(appData.sessions(RECIPES)[0]!.transcript).toHaveLength(1);
  });

  it("ignores typed turns when no Session is open", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("hello?");
    engine.pickProject(RECIPES);
    engine.typedTurn("anyone?");

    expect(fakes.jobs.turns).toEqual([]);
  });
});

describe("Session engine: closing and reopening Riffbook", () => {
  it("keeps past Sessions and their transcripts", () => {
    const appData = new FakeAppData();
    const before = setUp({ appData, startAt: 2_000 });
    startSession(before.engine, RECIPES);
    before.engine.typedTurn("first thought");
    before.fakes.clock.advance(500);
    before.engine.typedTurn("second thought");

    const { engine } = setUp({ appData, startAt: 90_000 });
    engine.pickProject(RECIPES);
    expect(screen(engine, "project").sessions).toEqual([
      { id: "1", title: "first thought", state: "Talking", startedAt: 2_000 },
    ]);
    engine.openSession("1");

    expect(entries(engine)).toEqual([
      { id: "turn-1", speaker: "owner", text: "first thought", at: 2_000 },
      { id: "turn-2", speaker: "owner", text: "second thought", at: 2_500 },
    ]);
  });

  it("continues a reopened Session's transcript where it left off", () => {
    const appData = new FakeAppData();
    const before = setUp({ appData });
    startSession(before.engine, RECIPES);
    before.engine.typedTurn("one");

    const { engine, fakes } = setUp({ appData, startAt: 5_000 });
    engine.pickProject(RECIPES);
    engine.openSession("1");
    engine.typedTurn("two");

    expect(entries(engine).map((e) => [e.id, e.text])).toEqual([
      ["turn-1", "one"],
      ["turn-2", "two"],
    ]);
    expect(fakes.jobs.turns).toEqual(["two"]);
    expect(appData.sessions(RECIPES)[0]!.transcript.map((e) => e.text)).toEqual(["one", "two"]);
  });

  it("numbers a new Session after the ones kept from before", () => {
    const appData = new FakeAppData();
    startSession(setUp({ appData }).engine, RECIPES);

    const { engine } = setUp({ appData });

    expect(startSession(engine, RECIPES)).toBe("2");
  });
});

describe("Session engine: typed turns", () => {
  it("shows a typed turn in the Interview pane as the owner's, stamped with the clock's time", () => {
    const { engine, fakes } = setUp({ startAt: 5_000 });
    startSession(engine);

    fakes.clock.advance(250);
    engine.typedTurn("Let's build a recipe app");

    expect(entries(engine)).toEqual([
      { id: "turn-1", speaker: "owner", text: "Let's build a recipe app", at: 5_250 },
    ]);
  });

  it("keeps turns in the order they were typed", () => {
    const { engine, fakes } = setUp();
    startSession(engine);

    engine.typedTurn("first");
    fakes.clock.advance(1_000);
    engine.typedTurn("second");

    expect(entries(engine).map((e) => e.text)).toEqual(["first", "second"]);
  });

  it("trims a typed turn and ignores one that is only whitespace", () => {
    const { engine, fakes } = setUp();
    startSession(engine);

    engine.typedTurn("   \n ");
    engine.typedTurn("  hello  ");

    expect(entries(engine).map((e) => e.text)).toEqual(["hello"]);
    expect(fakes.jobs.turns).toEqual(["hello"]);
  });

  it("sends a typed turn to the Jobs as a finished turn", () => {
    const { engine, fakes } = setUp();
    startSession(engine);

    engine.typedTurn("What about offline mode?");

    expect(fakes.jobs.turns).toEqual(["What about offline mode?"]);
  });

  it("tells listeners the new view model after each change, and stops once they unsubscribe", () => {
    const { engine } = setUp();
    startSession(engine);
    const seen: ViewModel[] = [];
    const unsubscribe = engine.onViewModel((vm) => seen.push(vm));

    engine.typedTurn("one");
    unsubscribe();
    engine.typedTurn("two");

    expect(seen).toHaveLength(1);
    const shown = seen[0]!.screen;
    expect(shown.kind === "session" && shown.interview.entries.map((e) => e.text)).toEqual(["one"]);
  });

  it("tells listeners when the screen changes", () => {
    const { engine } = setUp();
    const seen: string[] = [];
    engine.onViewModel((vm) => seen.push(vm.screen.kind));

    engine.pickProject(RECIPES);
    engine.newSession();
    engine.showProjectHome();
    engine.showProjects();

    expect(seen).toEqual(["project", "session", "project", "projects"]);
  });

  it("gives out view models a listener cannot use to change the Session", () => {
    const { engine } = setUp();
    startSession(engine);
    engine.typedTurn("one");

    (entries(engine) as unknown[]).push({ text: "forged" });
    screen(engine, "session").session.state = "Done";

    expect(entries(engine).map((e) => e.text)).toEqual(["one"]);
    expect(screen(engine, "session").session.state).toBe("Talking");
  });
});
