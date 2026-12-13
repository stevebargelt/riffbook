import { describe, expect, it } from "vitest";
import type { AskedQuestion, QuestionTag } from "./adapters";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "./playbook";
import { createSessionEngine, type SessionEngine } from "./session-engine";
import { createFakeAdapters, FakeAppData } from "./fakes";
import type { Screen, ViewModel } from "./view-model";

const DISCOVERY = parsePlaybook(discovery);
const RECIPES = "/Users/owner/code/recipes";
const LEDGER = "/Users/owner/code/ledger";
const ELSEWHERE = "/Volumes/work/side-project";

function setUp(options: { startAt?: number; appData?: FakeAppData; folders?: string[] } = {}) {
  const fakes = createFakeAdapters({ startAt: options.startAt ?? 1_000, appData: options.appData });
  fakes.projects.listed = [RECIPES, LEDGER];
  fakes.projects.folders = options.folders ?? [];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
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
  it("opens on the picker, listing the apps in home's AGENTS.md by name", () => {
    const { engine } = setUp();

    expect(screen(engine, "projects").projects).toEqual([
      { name: "ledger", path: LEDGER },
      { name: "recipes", path: RECIPES },
    ]);
  });

  it("lists no other folder, not even another repo under ~/code", () => {
    const { engine } = setUp({ folders: ["/Users/owner/code/scratch", ELSEWHERE] });

    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES]);
    engine.pickProject("/Users/owner/code/scratch");
    expect(engine.viewModel().screen.kind).toBe("projects");
  });

  it("lists an app once when home's AGENTS.md points at it twice", () => {
    const { engine, fakes } = setUp();
    fakes.projects.listed = [RECIPES, LEDGER, RECIPES];

    engine.showProjects();

    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES]);
  });

  it("reads home's AGENTS.md again on the way back to the picker, so an app added by hand shows", () => {
    const { engine, fakes } = setUp();
    engine.pickProject(RECIPES);
    fakes.projects.listed.push(ELSEWHERE);

    engine.showProjects();

    expect(screen(engine, "projects").projects.map((p) => p.name)).toEqual([
      "ledger",
      "recipes",
      "side-project",
    ]);
  });

  it("ignores a pick of a path that is not in the list", () => {
    const { engine } = setUp();

    engine.pickProject("/etc");

    expect(engine.viewModel().screen.kind).toBe("projects");
  });
});

describe('Session engine: "Adopt repo…"', () => {
  const REMOTE = "https://github.com/owner/side-project";
  const SIDE = { name: "side-project", path: ELSEWHERE };

  /** The picker, with a clone of a GitHub repo at ELSEWHERE that the owner picks in the dialog. */
  function withClone(remote: string | null = REMOTE) {
    const set = setUp({ folders: [ELSEWHERE] });
    if (remote) set.fakes.projects.remotes[ELSEWHERE] = remote;
    set.fakes.projects.choices = [ELSEWHERE];
    return set;
  }

  it("asks for an on-screen confirm before anything is written or run", async () => {
    const { engine, fakes } = withClone();

    await engine.adoptRepo();

    expect(screen(engine, "adopt")).toEqual({
      kind: "adopt",
      project: SIDE,
      remote: REMOTE,
      adopting: false,
      error: null,
      adopted: null,
    });
    expect(fakes.projects.adopted).toEqual([]);
    expect(fakes.projects.listed).not.toContain(ELSEWHERE);
  });

  it("adopts nothing without the confirm click: not by a typed or spoken turn, and not after leaving the confirm", async () => {
    const { engine, fakes } = withClone();
    await engine.confirmAdopt();
    await engine.adoptRepo();
    engine.typedTurn("yes");
    engine.showProjects();
    await engine.confirmAdopt();

    expect(fakes.projects.adopted).toEqual([]);
    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES]);
  });

  it("refuses a folder with no GitHub remote, says why, and offers no confirm", async () => {
    const { engine, fakes } = withClone(null);

    await engine.adoptRepo();
    await engine.confirmAdopt();

    expect(screen(engine, "adopt")).toMatchObject({ project: SIDE, remote: null, adopted: null });
    expect(screen(engine, "adopt").error).toBe(
      `${ELSEWHERE} has no GitHub remote: it is not the top of a git clone, or its origin is not on github.com. The agent runner builds only GitHub repos, so Riffbook adopts only their clones.`,
    );
    expect(fakes.projects.adopted).toEqual([]);
  });

  it("on confirm adds the pointer line and runs the installer, then shows its PR link and the owner's checklist", async () => {
    const { engine, fakes } = withClone();
    await engine.adoptRepo();

    await engine.confirmAdopt();

    expect(fakes.projects.adopted).toEqual([{ project: SIDE, remote: REMOTE }]);
    const { adopted, error } = screen(engine, "adopt");
    expect(error).toBeNull();
    expect(adopted?.prUrl).toBe("https://github.com/owner/side-project/pull/1");
    expect(adopted?.output).toBe(fakes.projects.installerOutput);
    expect(adopted?.checklist).toEqual([
      "Merge the installer's pull request once its checks are green.",
      "Set the repo's secrets CLAUDE_CODE_OAUTH_TOKEN and WORKFLOW_INSTALL_TOKEN, pasting each at the prompt of `gh secret set <name> --repo owner/side-project` in a terminal.",
      "Turn on auto-merge (the Kit's runner setup doc, step 7): `gh api -X PATCH repos/owner/side-project -F allow_auto_merge=true`, a branch rule on main that requires the CI checks, then `gh variable set AGENT_AUTOMERGE --body true --repo owner/side-project`.",
    ]);
  });

  it("lists the adopted repo in the picker, ready for a Session", async () => {
    const { engine } = withClone();
    await engine.adoptRepo();
    await engine.confirmAdopt();

    engine.showProjects();
    expect(screen(engine, "projects").projects.map((p) => p.path)).toEqual([LEDGER, RECIPES, ELSEWHERE]);
    engine.pickProject(ELSEWHERE);
    engine.newSession();
    expect(screen(engine, "session").project).toEqual(SIDE);
  });

  it("shows no PR link when the installer opened none", async () => {
    const { engine, fakes } = withClone();
    fakes.projects.installerOutput = "workflows: up to date on origin/main\n";
    await engine.adoptRepo();

    await engine.confirmAdopt();

    expect(screen(engine, "adopt").adopted).toMatchObject({
      prUrl: null,
      output: "workflows: up to date on origin/main\n",
    });
  });

  it("does not adopt an already-listed repo again: it skips the confirm and the install and opens its home", async () => {
    const { engine, fakes } = setUp();
    fakes.projects.remotes[RECIPES] = "https://github.com/owner/recipes";
    fakes.projects.choices = [`${RECIPES}/`];

    await engine.adoptRepo();
    await engine.confirmAdopt();

    expect(screen(engine, "project").project).toEqual({ name: "recipes", path: RECIPES });
    expect(fakes.projects.adopted).toEqual([]);
  });

  it("adopts once however often the confirm is clicked, holding the owner on it while adopting", async () => {
    const { engine, fakes } = withClone();
    await engine.adoptRepo();

    const first = engine.confirmAdopt();
    expect(screen(engine, "adopt").adopting).toBe(true);
    const second = engine.confirmAdopt();
    engine.showProjects();
    engine.pickProject(RECIPES);
    await Promise.all([first, second]);

    expect(fakes.projects.adopted).toHaveLength(1);
    expect(screen(engine, "adopt").adopted).not.toBeNull();
  });

  it("shows why adopting failed, so it can be tried again", async () => {
    const { engine, fakes } = withClone();
    fakes.projects.adoptFailure =
      "added its pointer line to ~/code/home/AGENTS.md, but install-agent-action failed: HTTP 401";
    await engine.adoptRepo();

    await engine.confirmAdopt();
    expect(screen(engine, "adopt")).toMatchObject({
      adopting: false,
      adopted: null,
      error:
        "Could not adopt side-project: added its pointer line to ~/code/home/AGENTS.md, but install-agent-action failed: HTTP 401",
    });
    fakes.projects.adoptFailure = undefined;
    await engine.confirmAdopt();

    expect(fakes.projects.adopted).toHaveLength(2);
    expect(screen(engine, "adopt")).toMatchObject({
      error: null,
      adopted: { prUrl: expect.any(String) as unknown },
    });
  });

  it("stays on the picker when the owner cancels the dialog or picks something that is not a folder", async () => {
    const { engine, fakes } = withClone();
    fakes.projects.choices = [undefined, "side-project", "/nowhere"];

    for (let i = 0; i < 3; i++) await engine.adoptRepo();

    expect(screen(engine, "projects").projects).toHaveLength(2);
  });

  it('ignores "Adopt repo…" while a Session is open, so its Interviewer keeps running', async () => {
    const { engine, fakes } = withClone();
    const id = startSession(engine, RECIPES);
    engine.typedTurn("hi");

    await engine.adoptRepo();

    expect(screen(engine, "session").session.id).toBe(id);
    expect(fakes.jobs.running()).toHaveLength(1);
    expect(fakes.projects.choices).toEqual([ELSEWHERE]);
  });

  it("leaves the owner where they are when they moved on while the dialog was open", async () => {
    const { engine } = withClone();

    const adopting = engine.adoptRepo();
    const id = startSession(engine, RECIPES);
    await adopting;

    expect(screen(engine, "session").session.id).toBe(id);
  });
});

describe('Session engine: "New project…"', () => {
  const PLANTS = "/Users/owner/code/plants";

  /** From the picker: "New project…", named `name`, at its on-screen confirm. */
  function named(engine: SessionEngine, name = "plants", whatItIs = "A plant log") {
    engine.newProject();
    engine.nameNewProject(name, whatItIs);
    return screen(engine, "new-project");
  }

  it("asks for a name and what it is, then shows on screen what one click will create, creating nothing yet", () => {
    const { engine, fakes } = setUp();

    engine.newProject();
    expect(screen(engine, "new-project")).toEqual({
      kind: "new-project",
      name: "",
      whatItIs: "",
      confirm: null,
      creating: false,
      error: null,
    });
    engine.nameNewProject("  plants ", " A plant\nlog ");

    expect(screen(engine, "new-project")).toEqual({
      kind: "new-project",
      name: "plants",
      whatItIs: "A plant log",
      confirm: { path: PLANTS, whatItIs: "A plant log" },
      creating: false,
      error: null,
    });
    expect(fakes.projects.created).toEqual([]);
  });

  it("creates the repo, clone and pointer line in one action on confirm, and opens the new Project ready for a Session", async () => {
    const { engine, fakes } = setUp();
    named(engine);

    await engine.createNewProject();

    expect(fakes.projects.created).toEqual([{ name: "plants", whatItIs: "A plant log" }]);
    expect(screen(engine, "project")).toEqual({
      kind: "project",
      project: { name: "plants", path: PLANTS },
      sessions: [],
      building: [],
    });
    engine.newSession();
    expect(screen(engine, "session").project.path).toBe(PLANTS);
    engine.showProjects();
    expect(screen(engine, "projects").projects.map((p) => p.name)).toEqual(["ledger", "plants", "recipes"]);
  });

  it("creates nothing without the on-screen confirm: not before a name, and not after leaving the screen", async () => {
    const { engine, fakes } = setUp();
    await engine.createNewProject();
    engine.newProject();
    await engine.createNewProject();
    engine.nameNewProject("plants", "A plant log");
    engine.showProjects();
    await engine.createNewProject();

    expect(fakes.projects.created).toEqual([]);
    expect(screen(engine, "projects").projects.map((p) => p.name)).toEqual(["ledger", "recipes"]);
  });

  it("creates once however often the confirm is clicked, showing that it is creating", async () => {
    const { engine, fakes } = setUp();
    named(engine);

    const first = engine.createNewProject();
    expect(screen(engine, "new-project").creating).toBe(true);
    const second = engine.createNewProject();
    await Promise.all([first, second]);

    expect(fakes.projects.created.map((p) => p.name)).toEqual(["plants"]);
  });

  it("refuses a name GitHub or ~/code would not take, or one already under ~/code, and says why", () => {
    const { engine } = setUp();

    for (const name of ["", "my app", ".dotfiles", "..", "a/b", "-foo", "foo.git", "x".repeat(101)]) {
      const shown = named(engine, name);
      expect(shown.confirm).toBeNull();
      expect(shown.error).toMatch(/letters, digits/);
      engine.showProjects();
    }
    const taken = named(engine, "recipes");
    expect(taken.confirm).toBeNull();
    expect(taken.error).toBe("~/code/recipes already exists.");
  });

  it("needs a few words of what it is before the confirm, and says so", () => {
    const { engine } = setUp();

    for (const whatItIs of ["", "  ", "\n"]) {
      const shown = named(engine, "plants", whatItIs);
      expect(shown.confirm).toBeNull();
      expect(shown.error).toBe("Say in a few words what it is.");
      engine.showProjects();
    }
  });

  it("goes back to the name from the confirm, keeping it, so a typo can be fixed", () => {
    const { engine } = setUp();
    named(engine, "plnats");

    engine.newProject();

    expect(screen(engine, "new-project")).toMatchObject({
      name: "plnats",
      whatItIs: "A plant log",
      confirm: null,
    });
    engine.nameNewProject("plants", "A plant log");
    expect(screen(engine, "new-project").confirm).toEqual({ path: PLANTS, whatItIs: "A plant log" });
  });

  it("shows why creating failed on the confirm screen, so it can be tried again", async () => {
    const { engine, fakes } = setUp();
    named(engine);
    fakes.projects.createFailure = "gh: not logged in to github.com";

    await engine.createNewProject();

    expect(screen(engine, "new-project")).toMatchObject({
      creating: false,
      confirm: { path: PLANTS, whatItIs: "A plant log" },
      error: "Could not create plants: gh: not logged in to github.com",
    });
    fakes.projects.createFailure = undefined;
    await engine.createNewProject();
    expect(screen(engine, "project").project.path).toBe(PLANTS);
  });

  it("keeps the owner on the confirm while creating, so how it ends is never missed", async () => {
    const { engine, fakes } = setUp();
    named(engine);
    fakes.projects.createFailure = "HTTP 502";

    const creating = engine.createNewProject();
    engine.showProjects();
    engine.pickProject(RECIPES);
    engine.newProject();
    await creating;

    expect(screen(engine, "new-project")).toMatchObject({
      name: "plants",
      creating: false,
      error: "Could not create plants: HTTP 502",
    });
  });

  it('is offered on the picker only: "New project…" anywhere else is ignored', () => {
    const { engine } = setUp();
    engine.pickProject(RECIPES);

    engine.newProject();
    engine.nameNewProject("plants", "A plant log");

    expect(screen(engine, "project").project.path).toBe(RECIPES);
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
      building: [],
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
      interview: {
        entries: [],
        live: "",
        notice: null,
        pointing: { picking: false, chip: null },
      },
      work: {
        questions: { asked: [], queued: [] },
        activity: [],
        decisions: [],
        interviewer: null,
        spec: null,
        specSections: [],
        tickets: [],
        build: [],
        devUrl: null,
        confirms: [],
      },
      web: { prototypes: [] },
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
        decisions: [],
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
    expect(fakes.jobs.started).toEqual([]);
    expect(appData.sessions(RECIPES)[0]!.transcript).toHaveLength(1);
  });

  it("ignores typed turns when no Session is open", () => {
    const { engine, fakes } = setUp();

    engine.typedTurn("hello?");
    engine.pickProject(RECIPES);
    engine.typedTurn("anyone?");

    expect(fakes.jobs.started).toEqual([]);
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
      { id: "entry-1", speaker: "owner", text: "first thought", at: 2_000 },
      { id: "entry-2", speaker: "owner", text: "second thought", at: 2_500 },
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
      ["entry-1", "one"],
      ["entry-2", "two"],
    ]);
    expect(fakes.jobs.started[0]!.turns).toEqual([
      "/mattpocock-skills:grilling Continuing this Session. Its transcript so far:\n\nOwner: one\n\nThe owner's turn now: two",
    ]);
    expect(appData.sessions(RECIPES)[0]!.transcript.map((e) => e.text)).toEqual(["one", "two"]);
  });

  it("numbers a new Session after the ones kept from before", () => {
    const appData = new FakeAppData();
    startSession(setUp({ appData }).engine, RECIPES);

    const { engine } = setUp({ appData });

    expect(startSession(engine, RECIPES)).toBe("2");
  });

  it("numbers a new Session past an earlier Session's worktree or branch when the app data is new (#78)", () => {
    const { engine, fakes } = setUp();
    // riffbook/1 is on origin and ~/code/worktrees/recipes/riffbook-3 is still on disk, from
    // Sessions this app data never held; the ledger's are its own.
    fakes.prototypes.taken.set(RECIPES, ["1", "3"]);
    fakes.prototypes.taken.set(LEDGER, ["7"]);

    expect(startSession(engine, RECIPES)).toBe("4");
    engine.showProjects();
    expect(startSession(engine, LEDGER)).toBe("8");
  });
});

describe("Session engine: typed turns", () => {
  it("shows a typed turn in the Interview pane as the owner's, stamped with the clock's time", () => {
    const { engine, fakes } = setUp({ startAt: 5_000 });
    startSession(engine);

    fakes.clock.advance(250);
    engine.typedTurn("Let's build a recipe app");

    expect(entries(engine)).toEqual([
      { id: "entry-1", speaker: "owner", text: "Let's build a recipe app", at: 5_250 },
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
    expect(fakes.jobs.started).toHaveLength(1);
    expect(fakes.jobs.started[0]!.turns).toEqual(["/mattpocock-skills:grilling hello"]);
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

function question(spoken: string, tag: QuestionTag = "useful"): AskedQuestion {
  return { spoken, tag, recommended: `${spoken} (recommended)`, longForm: `Why: ${spoken}` };
}

/** A Session run by text: the agent's voice is muted, so each line is shown whole at once. */
function mutedSession(startAt?: number) {
  const set = setUpSession(startAt);
  set.engine.setVoiceMuted(true);
  return set;
}

/** Riffbook with a Session open in a Project, as the Interviewer's rules need. */
function setUpSession(startAt?: number) {
  const set = setUp({ startAt });
  startSession(set.engine);
  return set;
}

const work = (engine: SessionEngine) => screen(engine, "session").work;
const queued = (engine: SessionEngine) => work(engine).questions.queued.map((q) => q.spoken);
const asked = (engine: SessionEngine) => work(engine).questions.asked.map((q) => q.spoken);
const agentLines = (engine: SessionEngine) =>
  entries(engine)
    .filter((e) => e.speaker === "agent")
    .map((e) => e.text);

describe("Session engine: the Interviewer", () => {
  it("starts no Job until the owner's first turn", () => {
    const { fakes } = setUpSession();

    expect(fakes.jobs.started).toEqual([]);
  });

  it("starts one grilling Interviewer on the first typed turn, opened with the Skill and that turn", () => {
    const { engine, fakes } = setUpSession();

    engine.typedTurn("A tiny app that reminds me to water my plants");

    expect(fakes.jobs.started).toHaveLength(1);
    const [job] = fakes.jobs.started;
    expect(job!.spec).toEqual({
      skill: "mattpocock-skills:grilling",
      purpose: "interview the owner",
      interviewer: true,
      skills: DISCOVERY.skills,
      writesPrototypeOf: null,
    });
    expect(job!.turns).toEqual(["/mattpocock-skills:grilling A tiny app that reminds me to water my plants"]);
  });

  it("sends each later typed turn to the same Interviewer as a turn-starting message", () => {
    const { engine, fakes } = setUpSession();

    engine.typedTurn("first");
    engine.typedTurn("What about offline mode?");

    expect(fakes.jobs.started).toHaveLength(1);
    expect(fakes.jobs.started[0]!.turns).toEqual([
      "/mattpocock-skills:grilling first",
      "What about offline mode?",
    ]);
  });

  it("streams the Interviewer's text into the Work pane", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;

    calls.text("## Decisions");
    calls.text(" so far");

    expect(work(engine).activity[0]!.text).toBe("## Decisions so far");
  });
});

describe("Session engine: the question queue", () => {
  it("shows each question in the Questions tab with its tag, recommended answer and long form", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("Who is it for?")); // asked at once: the owner's turn is owed a line

    const { id } = calls.ask({
      spoken: "Should it work offline? I'd say yes.",
      tag: "blocking",
      recommended: "Yes",
      longForm: "Offline changes how sync works.",
    });

    expect(work(engine).questions.queued).toEqual([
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
    const { engine, fakes } = setUpSession();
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
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;

    const ids = [calls.ask(question("a")).id, calls.ask(question("b")).id, calls.ask(question("c")).id];

    expect(new Set(ids).size).toBe(3);
  });
});

describe("Session engine: one question shown per owner turn (voice muted)", () => {
  it("shows the first question asked after a turn in the Interview pane at once, and only that one", () => {
    const { engine, fakes } = mutedSession(2_000);
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;

    fakes.clock.advance(4_000);
    calls.ask(question("Who is it for?", "useful"));
    calls.ask(question("Must it work offline?", "blocking"));

    expect(entries(engine).at(-1)).toMatchObject({
      speaker: "agent",
      text: "Who is it for?",
      at: 6_000,
    });
    expect(agentLines(engine)).toEqual(["Who is it for?"]);
    expect(asked(engine)).toEqual(["Who is it for?"]);
    expect(queued(engine)).toEqual(["Must it work offline?"]);
  });

  it("shows the top of the queue at the gap after the owner's next turn", () => {
    const { engine, fakes } = mutedSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("Who is it for?"));
    calls.ask(question("nice", "nice-to-know"));
    calls.ask(question("Must it work offline?", "blocking"));

    engine.typedTurn("Just me");

    expect(agentLines(engine)).toEqual(["Who is it for?", "Must it work offline?"]);
    expect(entries(engine).map((e) => e.text)).toEqual([
      "hi",
      "Who is it for?",
      "Just me",
      "Must it work offline?",
    ]);
    expect(queued(engine)).toEqual(["nice"]);
  });

  it("shows nothing between turns, however many questions arrive", () => {
    const { engine, fakes } = mutedSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.ask(question("one"));

    for (const spoken of ["two", "three", "four"]) calls.ask(question(spoken, "blocking"));
    fakes.clock.advance(60_000);

    expect(agentLines(engine)).toEqual(["one"]);
  });

  it("shows a reply at once, and it is the line the turn was owed", () => {
    const { engine, fakes } = mutedSession();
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
    const { engine, fakes } = mutedSession();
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
    const { engine, fakes } = setUpSession();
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
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    const { id } = calls.ask(question("asked"));
    calls.drop(id, "answered");

    expect(calls.drop(id, "answered")).toMatchObject({ ok: false });
    expect(calls.drop("q-nonsense", "stale")).toMatchObject({ ok: false });
  });

  it("refuses a Job that drops another Job's question, leaving it in the queue", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const oldJob = fakes.jobs.started[0]!;
    oldJob.calls.failed({ kind: "error", message: "the process exited" });
    engine.typedTurn("let's go again");
    const newJob = fakes.jobs.started[1]!;
    const { id } = newJob.calls.ask(question("Who is it for?"));
    newJob.calls.ask(question("Offline?"));
    const queuedId = work(engine).questions.queued[0]!.id;

    // The old Job's subprocess finishes a tool call after it was replaced.
    expect(oldJob.calls.drop(id, "answered")).toMatchObject({ ok: false });
    expect(oldJob.calls.drop(queuedId, "rewritten")).toMatchObject({ ok: false });

    expect(asked(engine)).toEqual(["Who is it for?"]);
    expect(queued(engine)).toEqual(["Offline?"]);
  });

  it("ignores everything a Job says after it has failed", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const { calls } = fakes.jobs.started[0]!;
    calls.failed({ kind: "error", message: "the process exited" });

    calls.ask(question("late"));
    calls.reply("late reply");
    calls.text("late text");

    expect(agentLines(engine)).toEqual([]);
    expect(queued(engine)).toEqual([]);
    expect(work(engine).activity[0]!.text).toBe("");
  });
});

describe("Session engine: when the Interviewer fails", () => {
  it("tells the owner to run `claude auth login` when there is no Claude login", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");

    fakes.jobs.started[0]!.calls.failed({ kind: "not-logged-in" });

    expect(screen(engine, "session").interview.notice).toContain("claude auth login");
    expect(fakes.jobs.started[0]!.closed).toBe(true);
  });

  it("shows why it stopped, closes it, and starts a fresh Interviewer on the next turn", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    fakes.jobs.started[0]!.calls.ask(question("Who is it for?"));

    fakes.jobs.started[0]!.calls.failed({ kind: "error", message: "the process exited" });

    expect(screen(engine, "session").interview.notice).toContain("the process exited");
    expect(fakes.jobs.started[0]!.closed).toBe(true);
    expect(work(engine).questions).toEqual({ asked: [], queued: [] });

    engine.typedTurn("try again");

    expect(screen(engine, "session").interview.notice).toBeNull();
    expect(fakes.jobs.running()).toHaveLength(1);
    expect(fakes.jobs.started[1]!.turns).toEqual([
      "/mattpocock-skills:grilling Continuing this Session. Its transcript so far:\n\nOwner: hi\nInterviewer: Who is it for?\n\nThe owner's turn now: try again",
    ]);
  });

  it("tells view-model listeners about the Interviewer's questions, replies, text and failure", () => {
    const { engine, fakes } = setUpSession();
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

describe("Session engine: the Interviewer belongs to the open Session", () => {
  it("keeps the Interviewer's lines in the Session's transcript, so they are there after Riffbook reopens", () => {
    const appData = new FakeAppData();
    const first = setUp({ appData });
    const id = startSession(first.engine);
    first.engine.typedTurn("hi");
    first.fakes.jobs.started[0]!.calls.ask(question("Who is it for?"));
    first.fakes.speech.finish();
    first.fakes.jobs.started[0]!.calls.reply("A reminder app.");
    first.fakes.speech.finish();

    const again = setUp({ appData });
    again.engine.pickProject(RECIPES);
    again.engine.openSession(id);

    expect(entries(again.engine).map((e) => [e.speaker, e.text])).toEqual([
      ["owner", "hi"],
      ["agent", "Who is it for?"],
      ["agent", "A reminder app."],
    ]);
  });

  it("closes the Interviewer when the owner leaves the Session, and ignores what it says after", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    const job = fakes.jobs.started[0]!;

    engine.showProjectHome();
    job.calls.reply("too late");

    expect(job.closed).toBe(true);
    expect(fakes.jobs.running()).toEqual([]);
    expect(fakes.jobs.conductors.every((conductor) => conductor.closed)).toBe(true);
    engine.openSession("1");
    expect(entries(engine).map((e) => e.text)).toEqual(["hi"]);
    expect(work(engine)).toEqual({
      questions: { asked: [], queued: [] },
      activity: [],
      decisions: [],
      interviewer: null,
      spec: null,
      specSections: [],
      tickets: [],
      build: [],
      devUrl: null,
      confirms: [],
    });
  });

  it("starts a fresh Interviewer on the first turn after a Session is reopened, given the transcript so far", () => {
    const { engine, fakes } = setUpSession();
    engine.typedTurn("hi");
    fakes.jobs.started[0]!.calls.reply("Who is it for?");
    fakes.speech.finish();
    engine.showProjectHome();
    engine.openSession("1");

    engine.typedTurn("back again");

    expect(fakes.jobs.running()).toHaveLength(1);
    expect(fakes.jobs.started[1]!.turns).toEqual([
      "/mattpocock-skills:grilling Continuing this Session. Its transcript so far:\n\n" +
        "Owner: hi\nInterviewer: Who is it for?\n\nThe owner's turn now: back again",
    ]);
  });

  it("starts no Interviewer in a Session that is Done", () => {
    const appData = new FakeAppData();
    appData.saveSession({
      id: "1",
      projectPath: RECIPES,
      state: "Done",
      startedAt: 0,
      playbook: "Discovery",
      jobs: [],
      transcript: [],
    });
    const { engine, fakes } = setUp({ appData });
    engine.pickProject(RECIPES);
    engine.openSession("1");

    engine.typedTurn("one more thing");

    expect(fakes.jobs.started).toEqual([]);
  });
});
