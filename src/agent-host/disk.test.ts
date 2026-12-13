// The real app data, home's AGENTS.md, "New project…" and "Adopt repo…", against a temporary
// folder standing in for the disk.

import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRecord } from "../engine/adapters";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine } from "../engine/session-engine";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters } from "../engine/fakes";
import { promised } from "../shared/promised";
import { githubRemote, githubRepoUrl, kitClone, repoAdopter, type RunTool } from "./adopt-repo";
import { fileAppData } from "./app-data";
import { listApps } from "./home-apps";
import { newProjectCreator, type RunGh } from "./new-project";
import { inspectFolder } from "./project-folders";
import {
  headOf,
  prototypeWorktree,
  pullInMain,
  savePrototype,
  takenSessionIds,
  TEMPLATE_COMMIT,
  worktreeQueue,
  type RunGit,
} from "./prototype-worktree";

/** Riffbook's prototype template, as the build ships it. */
const PROTOTYPE_TEMPLATE = path.join(__dirname, "..", "prototype-template");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "riffbook-disk-"));
  made.push(dir);
  return dir;
}

/** Home's `AGENTS.md`, in the home repo at `~/code/home`, for the user home folder `home`. */
const homeAgentsFile = (home: string) => path.join(home, "code", "home", "AGENTS.md");

/** Writes `text` as home's `AGENTS.md` in `home`, making the home repo's folder. */
function writeHomeAgents(home: string, text: string): void {
  mkdirSync(path.dirname(homeAgentsFile(home)), { recursive: true });
  writeFileSync(homeAgentsFile(home), text);
}

/** The apps the picker lists for the user home folder `home`. */
const appsOf = (home: string) => listApps(homeAgentsFile(home), home);

const record = (overrides: Partial<SessionRecord> = {}): SessionRecord => ({
  id: "1",
  projectPath: "/Users/owner/code/recipes",
  state: "Talking",
  startedAt: 1_000,
  playbook: "Discovery",
  jobs: [],
  transcript: [{ id: "turn-1", speaker: "owner", text: "hello", at: 1_000 }],
  ...overrides,
});

describe("app data on disk", () => {
  it("reads back what it saved, after a fresh start, keyed by Project", () => {
    const root = tempDir();
    fileAppData(root).saveSession(record());
    fileAppData(root).saveSession(record({ id: "1", projectPath: "/Users/owner/code/ledger" }));

    const reopened = fileAppData(root);

    expect(reopened.sessions("/Users/owner/code/recipes")).toEqual([record()]);
    expect(reopened.sessions("/Users/owner/code/ledger")).toHaveLength(1);
  });

  it("replaces a Session's record when it is saved again, leaving no partial files", () => {
    const root = tempDir();
    const appData = fileAppData(root);
    appData.saveSession(record());
    appData.saveSession(record({ state: "Building" }));

    expect(appData.sessions("/Users/owner/code/recipes").map((r) => r.state)).toEqual(["Building"]);
    const dir = path.join(root, "projects", encodeURIComponent("/Users/owner/code/recipes"));
    expect(readdirSync(dir)).toEqual(["1.json"]);
  });

  it("starts empty when nothing has been saved, and skips a record it cannot read", () => {
    const root = tempDir();
    const appData = fileAppData(root);
    expect(appData.sessions("/Users/owner/code/recipes")).toEqual([]);

    appData.saveSession(record());
    const dir = path.join(root, "projects", encodeURIComponent("/Users/owner/code/recipes"));
    writeFileSync(path.join(dir, "2.json"), "{ not json");

    expect(appData.sessions("/Users/owner/code/recipes").map((r) => r.id)).toEqual(["1"]);
  });

  it("skips a record of the wrong shape instead of failing the whole Project", () => {
    const root = tempDir();
    const appData = fileAppData(root);
    appData.saveSession(record());
    const dir = path.join(root, "projects", encodeURIComponent("/Users/owner/code/recipes"));
    const noTranscript: Partial<ReturnType<typeof record>> = record({ id: "2" });
    delete noTranscript.transcript;
    writeFileSync(path.join(dir, "2.json"), JSON.stringify(noTranscript));

    expect(appData.sessions("/Users/owner/code/recipes").map((r) => r.id)).toEqual(["1"]);
    expect(appData.sessionIds("/Users/owner/code/recipes").sort()).toEqual(["1", "2"]);
  });

  it("reads a record's Decisions back, reads one kept before Decisions were, and skips Decisions that are not a list", () => {
    const root = tempDir();
    const appData = fileAppData(root);
    const decided = record({
      decisions: [{ id: "decision-1", text: "Pin the Interviewer: grilling", at: 2_000 }],
    });
    appData.saveSession(decided);
    appData.saveSession(record({ id: "2" }));
    const dir = path.join(root, "projects", encodeURIComponent("/Users/owner/code/recipes"));
    writeFileSync(path.join(dir, "3.json"), JSON.stringify({ ...record({ id: "3" }), decisions: "pinned" }));

    const sessions = appData.sessions("/Users/owner/code/recipes").sort((a, b) => a.id.localeCompare(b.id));
    expect(sessions).toEqual([decided, record({ id: "2" })]);
  });

  it("never numbers a new Session over a record it cannot read", () => {
    const root = tempDir();
    const home = tempDir();
    const recipes = path.join(home, "code", "recipes");
    mkdirSync(path.join(recipes, ".git"), { recursive: true });
    writeHomeAgents(home, "## Apps\n\n- recipes: `~/code/recipes`\n");
    const dir = path.join(root, "projects", encodeURIComponent(recipes));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "1.json"), "{ not json");
    const engine = startEngine(root, home);

    engine.pickProject(recipes);
    engine.newSession();

    expect(engine.viewModel().screen).toMatchObject({ kind: "session", session: { id: "2" } });
    expect(readFileSync(path.join(dir, "1.json"), "utf8")).toBe("{ not json");
  });

  it("keeps a Session and its transcript across a restart of the engine on real files", () => {
    const root = tempDir();
    const home = tempDir();
    mkdirSync(path.join(home, "code", "recipes", ".git"), { recursive: true });
    writeHomeAgents(home, "## Apps\n\n- recipes: `~/code/recipes`\n");
    const start = () => startEngine(root, home);
    const first = start();
    first.pickProject(path.join(home, "code", "recipes"));
    first.newSession();
    first.typedTurn("kept on disk");

    const engine = start();
    engine.pickProject(path.join(home, "code", "recipes"));
    engine.openSession("1");

    const screen = engine.viewModel().screen;
    expect(screen.kind === "session" && screen.interview.entries.map((e) => e.text)).toEqual([
      "kept on disk",
    ]);
  });
});

/** An engine on the real app data under `root` and the real apps of `home`; the rest are fakes. */
function startEngine(root: string, home: string) {
  const fakes = createFakeAdapters({ startAt: 1_000 });
  return createSessionEngine(
    {
      ...fakes.adapters,
      appData: fileAppData(root),
      projects: { ...fakes.adapters.projects, apps: () => appsOf(home), inspect: inspectFolder },
    },
    parsePlaybook(discovery),
  );
}

describe("Projects on disk: home's AGENTS.md", () => {
  it("no longer lists a folder an earlier Riffbook added, and shows its Sessions again once it is listed", () => {
    const root = tempDir();
    const home = tempDir();
    const side = path.join(home, "work", "side");
    mkdirSync(path.join(side, ".git"), { recursive: true });
    writeFileSync(path.join(root, "added-folders.json"), JSON.stringify([side]));
    fileAppData(root).saveSession(record({ projectPath: side }));

    expect(startEngine(root, home).viewModel().screen).toEqual({ kind: "projects", projects: [] });
    writeHomeAgents(
      home,
      "## Apps\n\n- side: `~/work/side`. Clone from https://github.com/owner/side if missing.\n",
    );
    const engine = startEngine(root, home);
    engine.pickProject(side);

    const screen = engine.viewModel().screen;
    expect(screen.kind === "project" && screen.sessions.map((s) => s.title)).toEqual(["hello"]);
    expect(readFileSync(path.join(root, "added-folders.json"), "utf8")).toBe(JSON.stringify([side]));
  });

  it("lists each app with a pointer line in the Apps list whose folder exists, named as the line names it, and nothing else", () => {
    const home = tempDir();
    for (const name of ["recipes", "ledger", "scratch"])
      mkdirSync(path.join(home, "code", name, ".git"), { recursive: true });
    mkdirSync(path.join(home, "work", "side"), { recursive: true });
    writeHomeAgents(
      home,
      [
        "# Home",
        "",
        "## Apps",
        "",
        "- recipes (A recipe box): `~/code/recipes`. Clone from git@github.com:owner/recipes.git if missing. Public.",
        "- Ledger app: `~/code/ledger`",
        `* side: \`${path.join(home, "work", "side")}\` (adopted)`,
        "- gone: `~/code/gone`, https://github.com/owner/gone",
        "- notes in `~/code/scratch` are not a pointer line",
        "Run `~/code/scratch` by hand.",
        "",
        "## Tools",
        "",
        "- scratch: `~/code/scratch`",
        "",
      ].join("\r\n"),
    );

    expect(appsOf(home)).toEqual([
      { name: "recipes", path: path.join(home, "code", "recipes") },
      { name: "Ledger app", path: path.join(home, "code", "ledger") },
      { name: "side", path: path.join(home, "work", "side") },
    ]);
  });

  it("lists the apps of an Apps table, as the Kit's create-home writes it", () => {
    const home = tempDir();
    mkdirSync(path.join(home, "code", "pocket"), { recursive: true });
    writeHomeAgents(
      home,
      "## Apps\n\n| App | Where |\n|---|---|\n| pocket | `~/code/pocket` |\n| (none yet) | |\n",
    );

    expect(appsOf(home)).toEqual([{ name: "pocket", path: path.join(home, "code", "pocket") }]);
  });

  it("reads the dev URL an app's line names, and none that is not a web address", () => {
    const home = tempDir();
    for (const name of ["recipes", "ledger", "pocket", "shady"]) {
      mkdirSync(path.join(home, "code", name), { recursive: true });
    }
    writeHomeAgents(
      home,
      [
        "## Apps",
        "",
        "- recipes (A recipe box): `~/code/recipes`. Clone from git@github.com:owner/recipes.git if missing. Public. Dev URL: https://recipes-dev.example.com.",
        "- ledger: `~/code/ledger`. Dev URL: <http://ledger.local:8080/app>",
        "- shady: `~/code/shady`. Dev URL: javascript:alert(1)",
        "",
        "| App | Where | Notes |",
        "|---|---|---|",
        "| pocket | `~/code/pocket` | Dev URL: https://pocket-dev.example.com/ |",
        "",
      ].join("\n"),
    );

    expect(appsOf(home)).toEqual([
      {
        name: "recipes",
        path: path.join(home, "code", "recipes"),
        devUrl: "https://recipes-dev.example.com/",
      },
      { name: "ledger", path: path.join(home, "code", "ledger"), devUrl: "http://ledger.local:8080/app" },
      { name: "shady", path: path.join(home, "code", "shady") },
      { name: "pocket", path: path.join(home, "code", "pocket"), devUrl: "https://pocket-dev.example.com/" },
    ]);
  });

  it("lists nothing when home has no AGENTS.md", () => {
    expect(appsOf(tempDir())).toEqual([]);
  });

  it("takes any existing folder as a Project, named for it, and refuses a file or a missing path", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "file.txt"), "");

    expect(inspectFolder(dir)).toEqual({ name: path.basename(dir), path: dir });
    expect(inspectFolder(path.join(dir, "file.txt"))).toBeUndefined();
    expect(inspectFolder(path.join(dir, "missing"))).toBeUndefined();
  });
});

/**
 * Stands in for the owner's `gh`: records each call, and for `repo create <name> --clone` makes
 * the clone (a folder holding `.git`) in the folder it runs in and prints the repo's URL, as the
 * real one does when not on a terminal. `fail` makes `repo create` fail with that stderr instead,
 * having made the repo when `made`. `repo view` succeeds only for a repo it made.
 */
function standInGh(options: { fail?: string; made?: boolean; clone?: boolean } = {}) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const repos = new Set<string>();
  const gh: RunGh = (args, cwd) =>
    promised(() => {
      calls.push({ args, cwd });
      if (args[1] === "view") {
        if (!repos.has(args[2]!)) throw new Error("GraphQL: Could not resolve to a Repository");
        return "{}";
      }
      if (options.fail === undefined || options.made) repos.add(args[2]!);
      if (options.fail) throw new Error(options.fail);
      if (options.clone !== false) mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
      return `https://github.com/owner/${args[2]}\n`;
    });
  return { gh, calls };
}

/** Home's `AGENTS.md`: an `## Apps` list, then a paragraph that is not in it, then another section. */
const HOME_AGENTS = [
  "# Home",
  "",
  "Read me first.",
  "",
  "## Apps",
  "",
  "- recipes (A recipe box): `~/code/recipes`. Clone from git@github.com:owner/recipes.git if missing. Public.",
  "- ledger (Household accounts): `~/code/ledger`. Clone from git@github.com:owner/ledger.git if missing.",
  "  Private.",
  "",
  "Other repositories under `~/code` are not apps; leave them be.",
  "",
  "## Rules",
  "",
  "- Ask before pushing.",
  "",
].join("\n");

/** A user home folder with `~/code` and the home repo at `~/code/home`, its `AGENTS.md` holding `agents` (none when null). */
function homeWithRepo(agents: string | null = HOME_AGENTS) {
  const home = tempDir();
  const codeDir = path.join(home, "code");
  const homeRepo = path.join(codeDir, "home");
  mkdirSync(homeRepo, { recursive: true });
  const agentsFile = path.join(homeRepo, "AGENTS.md");
  if (agents !== null) writeFileSync(agentsFile, agents);
  return { home, codeDir, homeRepo, agentsFile };
}

describe('"New project…" on disk', () => {
  it("creates the public repo with gh, cloned into ~/code, and adds its pointer line as the last item of home's Apps list", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();
    const { gh, calls } = standInGh();

    const project = await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh })(
      "plants",
      "A plant log",
    );

    expect(calls).toEqual([
      {
        args: ["repo", "create", "plants", "--public", "--clone", "--description", "A plant log"],
        cwd: codeDir,
      },
    ]);
    expect(project).toEqual({ name: "plants", path: path.join(codeDir, "plants") });
    expect(readFileSync(agentsFile, "utf8")).toBe(
      HOME_AGENTS.replace(
        "  Private.\n",
        "  Private.\n- plants (A plant log): `~/code/plants`. Clone from git@github.com:owner/plants.git if missing. Public.\n",
      ),
    );
    expect(readdirSync(home)).toEqual(["code"]);
    expect(listApps(agentsFile, home)).toEqual([project]);
  });

  it("writes the remote as the URL gh printed when the Apps list shows no other form, keeping CRLF line ends", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo(
      "## Apps\r\n\r\n- notes: `~/code/notes`\r\n\r\n## Rules\r\n",
    );
    const { gh } = standInGh();

    await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh })("plants", "A plant log");

    expect(readFileSync(agentsFile, "utf8")).toBe(
      "## Apps\r\n\r\n- notes: `~/code/notes`\r\n" +
        "- plants (A plant log): `~/code/plants`. Clone from https://github.com/owner/plants if missing. Public.\r\n" +
        "\r\n## Rules\r\n",
    );
  });

  it("starts an empty Apps list right under its heading, at the end of a file with no newline", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo("# Home\n\n## Apps");
    const { gh } = standInGh();

    await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh })("plants", "A plant log");

    expect(readFileSync(agentsFile, "utf8")).toBe(
      "# Home\n\n## Apps\n\n- plants (A plant log): `~/code/plants`. Clone from https://github.com/owner/plants if missing. Public.\n",
    );
  });

  it("adds after the last item of a list with blank lines and indented paragraphs, in the first GitHub remote's form", async () => {
    const before =
      "## Apps\n\n" +
      "- wiki (A wiki): `~/code/wiki`. Clone from https://gitlab.com/owner/wiki.git if missing. Public.\n\n" +
      "  More about the wiki.\n\n" +
      "- ledger (Accounts): `~/code/ledger`. Clone from git@github.com:owner/ledger.git if missing. Private.\n\n" +
      "Other repositories under `~/code` are not apps.\n";
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo(before);

    await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh: standInGh().gh })(
      "plants",
      "A plant log",
    );

    expect(readFileSync(agentsFile, "utf8")).toBe(
      before.replace(
        "Private.\n",
        "Private.\n- plants (A plant log): `~/code/plants`. Clone from git@github.com:owner/plants.git if missing. Public.\n",
      ),
    );
  });

  it("keeps a paragraph right under an empty Apps list out of the new item", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo("## Apps\nNone yet.\n");

    await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh: standInGh().gh })(
      "plants",
      "A plant log",
    );

    expect(readFileSync(agentsFile, "utf8")).toBe(
      "## Apps\n\n- plants (A plant log): `~/code/plants`. Clone from https://github.com/owner/plants if missing. Public.\n\nNone yet.\n",
    );
  });

  it("does not add a second line for a repo the Apps list already points to", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();

    await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh: standInGh().gh })("recipes2", "Another");
    const once = readFileSync(agentsFile, "utf8");
    rmSync(path.join(codeDir, "recipes2"), { recursive: true });
    await newProjectCreator({ codeDir, homeDir: home, homeRepo, gh: standInGh().gh })("recipes2", "Again");

    expect(readFileSync(agentsFile, "utf8")).toBe(once);
    expect(once.match(/- recipes2 /g)).toHaveLength(1);
  });

  it("refuses before gh runs when home's AGENTS.md is missing or has no Apps list, and makes neither", async () => {
    const missing = homeWithRepo(null);
    const { gh, calls } = standInGh();
    await expect(
      newProjectCreator({ ...missing, homeDir: missing.home, gh })("plants", "A plant log"),
    ).rejects.toThrow("~/code/home/AGENTS.md is missing");
    expect(readdirSync(missing.homeRepo)).toEqual([]);

    const noApps = homeWithRepo("# Home\n\n## Rules\n\n- Ask before pushing.\n");
    await expect(
      newProjectCreator({ ...noApps, homeDir: noApps.home, gh })("plants", "A plant log"),
    ).rejects.toThrow("~/code/home/AGENTS.md has no `## Apps` list");
    expect(readFileSync(noApps.agentsFile, "utf8")).toBe("# Home\n\n## Rules\n\n- Ask before pushing.\n");

    expect(calls).toEqual([]);
    expect(readdirSync(missing.codeDir)).toEqual(["home"]);
    expect(readdirSync(noApps.codeDir)).toEqual(["home"]);
  });

  it("refuses before touching GitHub when ~/code/<name> exists, the name is not one folder, or what it is is blank", async () => {
    const { home, codeDir, homeRepo } = homeWithRepo();
    mkdirSync(path.join(codeDir, "recipes"), { recursive: true });
    const { gh, calls } = standInGh();
    const create = newProjectCreator({ codeDir, homeDir: home, homeRepo, gh });

    await expect(create("recipes", "A recipe box")).rejects.toThrow("~/code/recipes already exists");
    for (const name of ["", "..", ".hidden", "a/b", "../escape", "-foo", "plants.git"]) {
      await expect(create(name, "A plant log")).rejects.toThrow("A repo name is 1 to 100 letters");
    }
    await expect(create("plants", " \n ")).rejects.toThrow("Say in a few words what it is.");
    expect(calls).toEqual([]);
  });

  it("says why when gh fails or does not clone, and adds no pointer line", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();

    const failing = newProjectCreator({
      codeDir,
      homeDir: home,
      homeRepo,
      gh: standInGh({ fail: "HTTP 401" }).gh,
    });
    await expect(failing("plants", "A plant log")).rejects.toThrow("HTTP 401");
    const noClone = newProjectCreator({
      codeDir,
      homeDir: home,
      homeRepo,
      gh: standInGh({ clone: false }).gh,
    });
    await expect(noClone("plants", "A plant log")).rejects.toThrow(
      "did not clone it to ~/code/plants. To finish, run `gh repo clone plants ~/code/plants` and add its " +
        "pointer line to the `## Apps` list in ~/code/home/AGENTS.md.",
    );

    expect(readFileSync(agentsFile, "utf8")).toBe(HOME_AGENTS);
  });

  it("says how to finish when gh made the repo but failed to clone it", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();
    const { gh, calls } = standInGh({ fail: "Permission denied (publickey)", made: true });

    await expect(
      newProjectCreator({ codeDir, homeDir: home, homeRepo, gh })("plants", "A plant log"),
    ).rejects.toThrow(
      "gh made the repo but did not clone it (Permission denied (publickey)). To finish, run " +
        "`gh repo clone plants ~/code/plants` and add its pointer line to the `## Apps` list in ~/code/home/AGENTS.md.",
    );
    expect(calls.map((c) => c.args)).toEqual([
      ["repo", "create", "plants", "--public", "--clone", "--description", "A plant log"],
      ["repo", "view", "plants", "--json", "url"],
    ]);
    expect(readFileSync(agentsFile, "utf8")).toBe(HOME_AGENTS);
  });

  it("says the repo and clone are made, and gives the line, when home's AGENTS.md cannot be written", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();
    const gh: RunGh = (args, cwd) =>
      promised(() => {
        mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
        rmSync(agentsFile, { force: true, recursive: true });
        mkdirSync(agentsFile);
        return `https://github.com/owner/${args[2]}\n`;
      });

    const failure = newProjectCreator({ codeDir, homeDir: home, homeRepo, gh })("plants", "A plant log");

    await expect(failure).rejects.toThrow(
      "made the repo and its clone in ~/code/plants, but could not add its pointer line to ~/code/home/AGENTS.md (",
    );
    await expect(failure).rejects.toThrow(
      "Add `- plants (A plant log): `~/code/plants`. Clone from git@github.com:owner/plants.git if missing. Public.` " +
        "to its `## Apps` list yourself.",
    );
    expect(readdirSync(codeDir).sort()).toEqual(["home", "plants"]);
  });

  it("says the repo and clone are made, and adds no line, when gh prints no URL for the remote", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();
    const quiet: RunGh = (args, cwd) =>
      promised(() => {
        mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
        return "";
      });

    await expect(
      newProjectCreator({ codeDir, homeDir: home, homeRepo, gh: quiet })("plants", "A plant log"),
    ).rejects.toThrow(
      "made the repo and its clone in ~/code/plants, but gh did not say the repo's URL. " +
        "Add its pointer line to the `## Apps` list in ~/code/home/AGENTS.md yourself.",
    );
    expect(readFileSync(agentsFile, "utf8")).toBe(HOME_AGENTS);
  });
});

describe('"Adopt repo…" on disk', () => {
  const REMOTE = "https://github.com/owner/side";

  it("reads a clone's GitHub remote in each form git keeps it, and none for another host", () => {
    for (const url of [
      "https://github.com/owner/side",
      "https://github.com/owner/side.git",
      "https://token@github.com/owner/side.git\n",
      "git@github.com:owner/side.git",
      "ssh://git@github.com/owner/side.git",
    ]) {
      expect(githubRepoUrl(url)).toBe(REMOTE);
    }
    expect(githubRepoUrl("https://gitlab.com/owner/side.git")).toBeUndefined();
    expect(githubRepoUrl("/srv/git/side.git")).toBeUndefined();
  });

  it("asks git for a clone's origin, and finds none when git fails or the folder is not the top of a clone", async () => {
    const clone = tempDir();
    mkdirSync(path.join(clone, ".git"));
    mkdirSync(path.join(clone, "src"));
    const calls: Array<{ file: string; args: string[] }> = [];
    const run =
      (answer: () => string): RunTool =>
      (file, args) =>
        promised(() => {
          calls.push({ file, args });
          return answer();
        });
    const origin = run(() => "git@github.com:owner/side.git\n");

    expect(await githubRemote(clone, origin)).toBe(REMOTE);
    expect(calls).toEqual([{ file: "git", args: ["-C", clone, "remote", "get-url", "origin"] }]);
    expect(await githubRemote(path.join(clone, "src"), origin)).toBeUndefined();
    const noOrigin = run(() => {
      throw new Error("error: No such remote 'origin'");
    });
    expect(await githubRemote(clone, noOrigin)).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  /** Home's `AGENTS.md` with an `## Apps` list whose remote form is `git@….git`, then another section. */
  const ADOPT_AGENTS = [
    "# Home",
    "",
    "## Apps",
    "",
    "- recipes (A recipe box): `~/code/recipes`. Clone from git@github.com:owner/recipes.git if missing. Public.",
    "",
    "## Rules",
    "",
  ].join("\n");
  /** `ADOPT_AGENTS` once `side` is adopted. */
  const ADOPTED = ADOPT_AGENTS.replace(
    "Public.\n",
    "Public.\n- side (A side project): `~/work/side`. Clone from git@github.com:owner/side.git if missing. Private.\n",
  );

  /**
   * A home with the Kit cloned at `~/code/stevieb-kit` (its installer a stand-in), the home repo at
   * `~/code/home` and a clone at `~/work/side`.
   */
  function adoptHome(agents = ADOPT_AGENTS) {
    const home = tempDir();
    const installer = path.join(
      home,
      "code",
      "stevieb-kit",
      "runners",
      "github-actions",
      "bin",
      "install-agent-action",
    );
    mkdirSync(path.dirname(installer), { recursive: true });
    writeFileSync(installer, "#!/bin/sh\n", { mode: 0o755 });
    mkdirSync(path.join(home, "work", "side", ".git"), { recursive: true });
    writeHomeAgents(home, agents);
    const homeRepo = path.dirname(homeAgentsFile(home));
    return {
      home,
      homeRepo,
      agentsFile: homeAgentsFile(home),
      installer,
      project: { name: "side", path: path.join(home, "work", "side") },
    };
  }

  /**
   * Stands in for running `gh` and the installer: records each run. `gh repo view` prints `about`
   * (a private repo with a description by default) or fails with `ghFail`; the installer prints
   * `output` or fails with `fail`.
   */
  function standInRun(options: { output?: string; fail?: string; about?: string; ghFail?: string } = {}) {
    const runs: Array<{ file: string; args: string[]; cwd: string; env: Record<string, string> }> = [];
    const run: RunTool = (file, args, { cwd, env }) =>
      promised(() => {
        runs.push({ file, args, cwd, env });
        if (file === "gh") {
          if (options.ghFail) throw new Error(options.ghFail);
          return options.about ?? '{"description":"A side\\nproject ","visibility":"PRIVATE"}\n';
        }
        if (options.fail) throw new Error(options.fail);
        return (
          options.output ??
          "workflows: https://github.com/owner/side/pull/7\nlabel ready-for-agent: created\n"
        );
      });
    return { run, runs };
  }

  it("adds the pointer line, with what GitHub says the repo is, as the last item of home's Apps list, then runs the Kit's installer with AGENT_HELPERS at home's bin/, and returns its PR link", async () => {
    const { home, homeRepo, agentsFile, installer, project } = adoptHome();
    const { run, runs } = standInRun();

    const installed = await repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE);

    expect(readFileSync(agentsFile, "utf8")).toBe(ADOPTED);
    expect(runs).toEqual([
      {
        file: "gh",
        args: ["repo", "view", REMOTE, "--json", "description,visibility"],
        cwd: home,
        env: { GH_PROMPT_DISABLED: "1" },
      },
      {
        file: installer,
        args: ["side"],
        cwd: home,
        env: {
          AGENT_CLONE_ROOT: path.join(home, "work"),
          AGENT_HELPERS: path.join(homeRepo, "bin"),
          GH_PROMPT_DISABLED: "1",
        },
      },
    ]);
    expect(installed).toEqual({
      prUrl: "https://github.com/owner/side/pull/7",
      output: "workflows: https://github.com/owner/side/pull/7\nlabel ready-for-agent: created\n",
    });
    expect(appsOf(home)).toEqual([project]);
  });

  it("finds no PR link when the installer opened none", async () => {
    const { home, homeRepo, project } = adoptHome();
    const { run } = standInRun({ output: "workflows: up to date on origin/main\n" });

    expect((await repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE)).prUrl).toBeUndefined();
  });

  it("runs the installer from the Kit clone home's AGENTS.md names", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();
    const kit = path.join(home, "src", "kit");
    writeFileSync(
      agentsFile,
      `${ADOPT_AGENTS}\n## The Kit\n\nThe Kit's clone on this machine: \`${kit}\`.\n`,
    );
    const installer = path.join(kit, "runners", "github-actions", "bin", "install-agent-action");
    mkdirSync(path.dirname(installer), { recursive: true });
    writeFileSync(installer, "#!/bin/sh\n", { mode: 0o755 });
    const { run, runs } = standInRun();

    await repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE);

    expect(kitClone(home, agentsFile)).toBe(kit);
    expect(runs.map((r) => r.file)).toEqual(["gh", installer]);
  });

  it("changes nothing when the Kit's installer is missing, and says where it looked", async () => {
    const { home, homeRepo, agentsFile, installer, project } = adoptHome();
    rmSync(installer);
    const { run, runs } = standInRun();

    await expect(repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE)).rejects.toThrow(
      "the Kit's install-agent-action is not at ~/code/stevieb-kit/runners/github-actions/bin/install-agent-action.",
    );
    expect(runs).toEqual([]);
    expect(readFileSync(agentsFile, "utf8")).toBe(ADOPT_AGENTS);
  });

  it("says the pointer line is in and how to finish when the installer fails, and adds the line once on a retry", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();

    await expect(
      repoAdopter({
        homeDir: home,
        homeRepo,
        run: standInRun({ fail: "push of ci/agent-runner failed; nothing opened" }).run,
      })(project, REMOTE),
    ).rejects.toThrow(
      "added its pointer line to ~/code/home/AGENTS.md, but install-agent-action failed (push of ci/agent-runner failed; nothing opened). To finish, run " +
        "`AGENT_CLONE_ROOT=~/work AGENT_HELPERS=~/code/home/bin ~/code/stevieb-kit/runners/github-actions/bin/install-agent-action side` in a terminal, or try again",
    );
    await repoAdopter({ homeDir: home, homeRepo, run: standInRun().run })(project, REMOTE);

    expect(readFileSync(agentsFile, "utf8")).toBe(ADOPTED);
  });

  it("runs nothing when home's AGENTS.md cannot be written", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();
    rmSync(agentsFile);
    mkdirSync(agentsFile);
    const { run, runs } = standInRun();

    await expect(repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE)).rejects.toThrow(
      /^could not add its pointer line to ~\/code\/home\/AGENTS.md \(.*\); nothing was installed$/,
    );
    expect(runs.map((r) => r.file)).toEqual(["gh"]);
  });

  it("writes and runs nothing when home's AGENTS.md is missing or has no Apps list", async () => {
    for (const agents of [null, "# Home\n\n## Rules\n"]) {
      const { home, homeRepo, agentsFile, project } = adoptHome();
      if (agents === null) rmSync(agentsFile);
      else writeFileSync(agentsFile, agents);
      const { run, runs } = standInRun();

      await expect(repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE)).rejects.toThrow(
        agents === null
          ? "could not add its pointer line to ~/code/home/AGENTS.md (~/code/home/AGENTS.md is missing); nothing was installed"
          : "could not add its pointer line to ~/code/home/AGENTS.md (~/code/home/AGENTS.md has no `## Apps` list); nothing was installed",
      );
      expect(runs.map((r) => r.file)).toEqual(["gh"]);
      if (agents !== null) expect(readFileSync(agentsFile, "utf8")).toBe(agents);
    }
  });

  it("writes a public repo's line ending in Public., and leaves out what it is when GitHub has no description", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();
    const { run } = standInRun({ about: '{"description":"","visibility":"PUBLIC"}' });

    await repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE);

    expect(readFileSync(agentsFile, "utf8")).toBe(
      ADOPT_AGENTS.replace(
        "Public.\n",
        "Public.\n- side: `~/work/side`. Clone from git@github.com:owner/side.git if missing. Public.\n",
      ),
    );
  });

  it("adopts a repo whose description has parentheses, and the picker then lists it", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();
    const { run, runs } = standInRun({
      about: '{"description":"A side (beta) project","visibility":"PRIVATE"}',
    });

    await repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE);

    expect(readFileSync(agentsFile, "utf8")).toContain(
      "- side (A side (beta) project): `~/work/side`. Clone from git@github.com:owner/side.git if missing. Private.\n",
    );
    expect(runs.map((r) => r.file)).toEqual(["gh", expect.stringContaining("install-agent-action")]);
    expect(listApps(agentsFile, home)).toContainEqual({ name: "side", path: project.path });
  });

  it("writes and runs nothing more when gh cannot read the repo", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();
    const { run, runs } = standInRun({ ghFail: "HTTP 404: Not Found" });

    await expect(repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE)).rejects.toThrow(
      "gh could not read https://github.com/owner/side (HTTP 404: Not Found); nothing was changed",
    );
    expect(runs.map((r) => r.file)).toEqual(["gh"]);
    expect(readFileSync(agentsFile, "utf8")).toBe(ADOPT_AGENTS);
  });

  it("installs nothing when the Apps list already names another folder with the clone's name", async () => {
    const { home, homeRepo, agentsFile, project } = adoptHome();
    mkdirSync(path.join(home, "code", "side"), { recursive: true });
    const agents = ADOPT_AGENTS.replace(
      "Public.\n",
      "Public.\n- side (Another side): `~/code/side`. Clone from git@github.com:owner/side.git if missing. Public.\n",
    );
    writeFileSync(agentsFile, agents);
    const { run, runs } = standInRun();

    await expect(repoAdopter({ homeDir: home, homeRepo, run })(project, REMOTE)).rejects.toThrow(
      "~/code/home/AGENTS.md already lists another app named side; nothing was written or installed",
    );
    expect(runs.map((r) => r.file)).toEqual(["gh"]);
    expect(readFileSync(agentsFile, "utf8")).toBe(agents);
  });
});

describe("a Session's prototype worktree", () => {
  // The owner's git, with the name and email their config would give it.
  const identity = {
    GIT_AUTHOR_NAME: "Owner",
    GIT_AUTHOR_EMAIL: "owner@example.com",
    GIT_COMMITTER_NAME: "Owner",
    GIT_COMMITTER_EMAIL: "owner@example.com",
  };
  const git: RunGit = (args, cwd) =>
    new Promise((resolve, reject) =>
      execFile("git", args, { cwd, env: { ...process.env, ...identity } }, (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
      ),
    );

  /** ~/code/plants with one commit, its `origin` a bare repo beside it. */
  async function plantsRepo() {
    const root = tempDir();
    const remote = path.join(root, "plants.git");
    const project = path.join(root, "code", "plants");
    mkdirSync(project, { recursive: true });
    await git(["init", "--bare", "--initial-branch=main", remote], root);
    await git(["init", "--initial-branch=main"], project);
    writeFileSync(path.join(project, "README.md"), "# plants\n");
    await git(["add", "README.md"], project);
    await git(
      ["-c", "user.name=Owner", "-c", "user.email=owner@example.com", "commit", "-m", "init"],
      project,
    );
    await git(["remote", "add", "origin", remote], project);
    await git(["push", "origin", "main"], project);
    return {
      root,
      remote,
      project,
      worktreesDir: path.join(root, "code", "worktrees"),
      templateDir: PROTOTYPE_TEMPLATE,
    };
  }

  it("makes ~/code/worktrees/<app>/riffbook-<session> on riffbook/<session> and pushes the branch", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();

    const made = await prototypeWorktree(
      { worktreesDir, templateDir, git },
      { purpose: "the watering screen", projectPath: project, sessionId: "7", folder: "the-watering-screen" },
    );

    const folder = path.join(worktreesDir, "plants", "riffbook-7");
    expect(made).toEqual({
      path: folder,
      prototype: path.join(folder, "prototypes", "the-watering-screen"),
      branch: "riffbook/7",
    });
    expect((await git(["branch", "--show-current"], made.path)).trim()).toBe("riffbook/7");
    // Pushed: main, and the template's commit on top.
    expect((await git(["--git-dir", remote, "rev-parse", "riffbook/7~1"], project)).trim()).toBe(
      (await git(["rev-parse", "main"], project)).trim(),
    );
    expect((await git(["rev-parse", "--abbrev-ref", "@{upstream}"], made.path)).trim()).toBe(
      "origin/riffbook/7",
    );
  });

  it("starts the branch from origin's main, freshly fetched, not the Project's stale checkout (#37)", async () => {
    const { root, remote, project, worktreesDir, templateDir } = await plantsRepo();
    // A pull request merged on GitHub since the Project's folder last pulled.
    const elsewhere = path.join(root, "elsewhere");
    await git(["clone", remote, elsewhere], root);
    writeFileSync(path.join(elsewhere, "CHANGELOG.md"), "merged\n");
    await git(["add", "CHANGELOG.md"], elsewhere);
    await git(["commit", "-m", "feat: merged on GitHub (#3)"], elsewhere);
    await git(["push", "origin", "main"], elsewhere);
    const merged = (await git(["rev-parse", "HEAD"], elsewhere)).trim();

    const made = await prototypeWorktree(
      { worktreesDir, templateDir, git },
      { purpose: "the watering screen", projectPath: project, sessionId: "7", folder: "the-watering-screen" },
    );

    expect((await git(["rev-parse", "HEAD~1"], made.path)).trim()).toBe(merged);
    expect((await git(["--git-dir", remote, "rev-parse", "riffbook/7~1"], project)).trim()).toBe(merged);
    // The Project's own checkout is left as it was.
    expect((await git(["log", "-1", "--format=%s", "main"], project)).trim()).toBe("init");
  });

  it("starts the prototype from Riffbook's template, in the worktree's prototype folder, committed and pushed", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();

    const made = await prototypeWorktree(
      { worktreesDir, templateDir, git },
      { purpose: "the watering screen", projectPath: project, sessionId: "7", folder: "the-watering-screen" },
    );

    const pushed = (await git(["--git-dir", remote, "ls-tree", "-r", "--name-only", "riffbook/7"], project))
      .trim()
      .split("\n");
    expect(pushed).toEqual(
      expect.arrayContaining([
        "README.md",
        "prototypes/the-watering-screen/.gitignore",
        "prototypes/the-watering-screen/index.html",
        "prototypes/the-watering-screen/package.json",
        "prototypes/the-watering-screen/riffbook-plugin.js",
        "prototypes/the-watering-screen/src/App.tsx",
        "prototypes/the-watering-screen/src/main.tsx",
        "prototypes/the-watering-screen/vite.config.ts",
      ]),
    );
    expect(pushed).not.toContain("prototypes/the-watering-screen/gitignore");
    expect((await git(["--git-dir", remote, "log", "-1", "--format=%s", "riffbook/7"], project)).trim()).toBe(
      TEMPLATE_COMMIT,
    );
    expect(readFileSync(path.join(made.prototype, "riffbook-plugin.js"), "utf8")).toBe(
      readFileSync(path.join(templateDir, "riffbook-plugin.js"), "utf8"),
    );
    expect((await git(["status", "--porcelain"], made.path)).trim()).toBe("");
  });

  it("leaves the prototype as its Job wrote it when the worktree is reused", async () => {
    const { project, worktreesDir, templateDir } = await plantsRepo();
    const request = {
      purpose: "the watering screen",
      projectPath: project,
      sessionId: "7",
      folder: "the-watering-screen",
    };
    const first = await prototypeWorktree({ worktreesDir, templateDir, git }, request);
    writeFileSync(path.join(first.prototype, "src", "App.tsx"), "export const App = () => <h1>Water</h1>;\n");

    await prototypeWorktree({ worktreesDir, templateDir, git }, request);

    expect(readFileSync(path.join(first.prototype, "src", "App.tsx"), "utf8")).toBe(
      "export const App = () => <h1>Water</h1>;\n",
    );
    expect((await git(["log", "--format=%s"], first.path)).trim().split("\n")).toEqual([
      TEMPLATE_COMMIT,
      "init",
    ]);
  });

  it("commits the template on the next try when its first commit failed", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();
    const request = {
      purpose: "the watering screen",
      projectPath: project,
      sessionId: "7",
      folder: "the-watering-screen",
    };
    // git with no name or email to commit under, as on a Mac whose owner never set them.
    const noIdentity: RunGit = (args, cwd) =>
      args[0] === "commit" ? Promise.reject(new Error("Author identity unknown")) : git(args, cwd);
    await expect(prototypeWorktree({ worktreesDir, templateDir, git: noIdentity }, request)).rejects.toThrow(
      /identity/,
    );

    await prototypeWorktree({ worktreesDir, templateDir, git }, request);

    expect((await git(["--git-dir", remote, "log", "-1", "--format=%s", "riffbook/7"], project)).trim()).toBe(
      TEMPLATE_COMMIT,
    );
  });

  it("commits the template past a pre-commit hook of the Project's that would reject it", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();
    const hook = path.join(project, ".git", "hooks", "pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n", { mode: 0o755 });

    await prototypeWorktree(
      { worktreesDir, templateDir, git },
      { purpose: "the watering screen", projectPath: project, sessionId: "7", folder: "the-watering-screen" },
    );

    expect((await git(["--git-dir", remote, "log", "-1", "--format=%s", "riffbook/7"], project)).trim()).toBe(
      TEMPLATE_COMMIT,
    );
  });

  it("reuses the worktree the next time, pushing what was committed in it", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();
    const request = {
      purpose: "the watering screen",
      projectPath: project,
      sessionId: "7",
      folder: "the-watering-screen",
    };
    const first = await prototypeWorktree({ worktreesDir, templateDir, git }, request);
    writeFileSync(path.join(first.path, "App.tsx"), "export const App = () => null;\n");
    await git(["add", "App.tsx"], first.path);
    await git(
      ["-c", "user.name=Job", "-c", "user.email=job@example.com", "commit", "-m", "sketch"],
      first.path,
    );

    const again = await prototypeWorktree({ worktreesDir, templateDir, git }, request);

    expect(again).toEqual(first);
    expect((await git(["--git-dir", remote, "log", "-1", "--format=%s", "riffbook/7"], project)).trim()).toBe(
      "sketch",
    );
  });

  it("says why when the Project has no origin to push to", async () => {
    const { project, worktreesDir, templateDir } = await plantsRepo();
    await git(["remote", "remove", "origin"], project);

    await expect(
      prototypeWorktree(
        { worktreesDir, templateDir, git },
        { purpose: "p", projectPath: project, sessionId: "7", folder: "p" },
      ),
    ).rejects.toThrow(/origin/);
  });

  it("refuses to take over a branch origin already has from an earlier Session, and makes no worktree (#78)", async () => {
    const { root, remote, project, worktreesDir, templateDir } = await plantsRepo();
    // Another Mac's Session 7 pushed riffbook/7 after this clone last fetched.
    const elsewhere = path.join(root, "elsewhere");
    await git(["clone", remote, elsewhere], root);
    await git(["switch", "-c", "riffbook/7"], elsewhere);
    writeFileSync(path.join(elsewhere, "sketch.txt"), "theirs\n");
    await git(["add", "sketch.txt"], elsewhere);
    await git(["commit", "-m", "their prototype"], elsewhere);
    await git(["push", "origin", "riffbook/7"], elsewhere);
    const theirs = (await git(["rev-parse", "HEAD"], elsewhere)).trim();

    await expect(
      prototypeWorktree(
        { worktreesDir, templateDir, git },
        { purpose: "p", projectPath: project, sessionId: "7", folder: "p" },
      ),
    ).rejects.toThrow(/riffbook\/7/);

    expect((await git(["--git-dir", remote, "rev-parse", "riffbook/7"], project)).trim()).toBe(theirs);
    expect(existsSync(path.join(worktreesDir, "plants", "riffbook-7"))).toBe(false);
    // Fetched, so the next new Session is numbered past it.
    const gitSync = (args: string[], cwd: string) => execFileSync("git", args, { cwd, encoding: "utf8" });
    expect(takenSessionIds({ worktreesDir, git: gitSync }, project)).toEqual(["7"]);
  });
});

describe("the Session ids an earlier Session's prototype has taken (#78)", () => {
  const identity = {
    GIT_AUTHOR_NAME: "Owner",
    GIT_AUTHOR_EMAIL: "owner@example.com",
    GIT_COMMITTER_NAME: "Owner",
    GIT_COMMITTER_EMAIL: "owner@example.com",
  };
  const git = (args: string[], cwd: string) =>
    execFileSync("git", args, { cwd, env: { ...process.env, ...identity }, encoding: "utf8", stdio: "pipe" });

  /** A Project whose origin has main and riffbook/1, pushed by an earlier Session. */
  function plantsWithAnEarlierSession() {
    const root = tempDir();
    const remote = path.join(root, "plants.git");
    const earlier = path.join(root, "earlier");
    git(["init", "--bare", "--initial-branch=main", remote], root);
    git(["clone", remote, earlier], root);
    git(["commit", "--allow-empty", "-m", "init"], earlier);
    git(["push", "origin", "main"], earlier);
    git(["switch", "-c", "riffbook/1"], earlier);
    git(["commit", "--allow-empty", "-m", "Session 1's prototype"], earlier);
    git(["push", "origin", "riffbook/1"], earlier);
    return { root, remote, worktreesDir: path.join(root, "code", "worktrees") };
  }

  it("finds a branch on origin in a fresh clone, as on a new Mac", () => {
    const { root, remote, worktreesDir } = plantsWithAnEarlierSession();
    const project = path.join(root, "code", "plants");
    git(["clone", remote, project], root);

    expect(takenSessionIds({ worktreesDir, git }, project)).toEqual(["1"]);
  });

  it("finds a leftover worktree folder and a local branch, and each id once", () => {
    const { root, remote, worktreesDir } = plantsWithAnEarlierSession();
    const project = path.join(root, "code", "plants");
    git(["clone", remote, project], root);
    git(["branch", "riffbook/1", "origin/riffbook/1"], project);
    git(["branch", "riffbook/5", "main"], project);
    mkdirSync(path.join(worktreesDir, "plants", "riffbook-3"), { recursive: true });
    mkdirSync(path.join(worktreesDir, "plants", "notes"), { recursive: true });
    // Another Project's worktree is not this one's.
    mkdirSync(path.join(worktreesDir, "ledger", "riffbook-9"), { recursive: true });

    expect(takenSessionIds({ worktreesDir, git }, project).sort()).toEqual(["1", "3", "5"]);
  });

  it("still finds the worktree folders when git fails", () => {
    const root = tempDir();
    const project = path.join(root, "code", "plants");
    mkdirSync(project, { recursive: true });
    const worktreesDir = path.join(root, "code", "worktrees");
    mkdirSync(path.join(worktreesDir, "plants", "riffbook-2"), { recursive: true });

    expect(takenSessionIds({ worktreesDir, git }, project)).toEqual(["2"]);
  });
});

describe("saving a Session's prototype", () => {
  const identity = {
    GIT_AUTHOR_NAME: "Owner",
    GIT_AUTHOR_EMAIL: "owner@example.com",
    GIT_COMMITTER_NAME: "Owner",
    GIT_COMMITTER_EMAIL: "owner@example.com",
  };
  const git: RunGit = (args, cwd) =>
    new Promise((resolve, reject) =>
      execFile("git", args, { cwd, env: { ...process.env, ...identity } }, (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
      ),
    );

  /** ~/code/plants pushed to a bare `origin`, with Session 7's prototype worktree made. */
  async function prototypeMade() {
    const root = tempDir();
    const remote = path.join(root, "plants.git");
    const project = path.join(root, "code", "plants");
    mkdirSync(project, { recursive: true });
    await git(["init", "--bare", "--initial-branch=main", remote], root);
    await git(["init", "--initial-branch=main"], project);
    writeFileSync(path.join(project, "README.md"), "# plants\n");
    await git(["add", "README.md"], project);
    await git(["commit", "-m", "init"], project);
    await git(["remote", "add", "origin", remote], project);
    await git(["push", "origin", "main"], project);
    const worktree = await prototypeWorktree(
      { worktreesDir: path.join(root, "code", "worktrees"), templateDir: PROTOTYPE_TEMPLATE, git },
      { purpose: "the watering screen", projectPath: project, sessionId: "7", folder: "the-watering-screen" },
    );
    const onOrigin = async (args: string[]) => (await git(["--git-dir", remote, ...args], project)).trim();
    return { worktree, onOrigin };
  }

  it("commits what the Job wrote in the prototype folder, past the Project's hooks, and pushes the branch", async () => {
    const { worktree, onOrigin } = await prototypeMade();
    writeFileSync(
      path.join(worktree.prototype, "src", "App.tsx"),
      "export function App() { return <p>Water</p>; }\n",
    );
    mkdirSync(path.join(worktree.prototype, "src", "screens"));
    writeFileSync(path.join(worktree.prototype, "src", "screens", "Watering.tsx"), "export {};\n");
    // Installed packages are not the prototype: the template ignores them.
    mkdirSync(path.join(worktree.prototype, "node_modules", "react"), { recursive: true });
    writeFileSync(path.join(worktree.prototype, "node_modules", "react", "index.js"), "");
    const hooks = path.join(worktree.path, "..", "hooks");
    mkdirSync(hooks);
    writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(path.join(hooks, "pre-push"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await git(["config", "core.hooksPath", hooks], worktree.path);

    await savePrototype(git, worktree, "the watering screen");

    expect(await onOrigin(["log", "-1", "--format=%s", "riffbook/7"])).toBe(
      "chore: the watering screen, as the prototype's Job wrote it",
    );
    expect(await onOrigin(["show", "riffbook/7:prototypes/the-watering-screen/src/App.tsx"])).toBe(
      "export function App() { return <p>Water</p>; }",
    );
    const files = (await onOrigin(["ls-tree", "-r", "--name-only", "riffbook/7"])).split("\n");
    expect(files).toContain("prototypes/the-watering-screen/src/screens/Watering.tsx");
    expect(files.filter((f) => f.includes("node_modules"))).toEqual([]);
    expect((await git(["status", "--porcelain"], worktree.path)).trim()).toBe("");
  });

  it("gives a second prototype in the Session a folder of its own, from the template, and leaves the first's as its Job wrote it (#93)", async () => {
    const { worktree: watering, onOrigin } = await prototypeMade();
    writeFileSync(
      path.join(watering.prototype, "src", "App.tsx"),
      "export const App = () => <p>Water</p>;\n",
    );
    await savePrototype(git, watering, "the watering screen");
    const worktreesDir = path.dirname(path.dirname(watering.path));
    const project = path.join(path.dirname(worktreesDir), "plants");

    const settings = await prototypeWorktree(
      { worktreesDir, templateDir: PROTOTYPE_TEMPLATE, git },
      { purpose: "the settings screen", projectPath: project, sessionId: "7", folder: "the-settings-screen" },
    );

    expect(settings.path).toBe(watering.path);
    expect(settings.branch).toBe(watering.branch);
    expect(settings.prototype).toBe(path.join(watering.path, "prototypes", "the-settings-screen"));
    expect(readFileSync(path.join(settings.prototype, "src", "App.tsx"), "utf8")).toBe(
      readFileSync(path.join(PROTOTYPE_TEMPLATE, "src", "App.tsx"), "utf8"),
    );
    expect(readFileSync(path.join(watering.prototype, "src", "App.tsx"), "utf8")).toBe(
      "export const App = () => <p>Water</p>;\n",
    );
    expect(await onOrigin(["log", "-1", "--format=%s", "riffbook/7"])).toBe(TEMPLATE_COMMIT);
    expect(await onOrigin(["show", "riffbook/7:prototypes/the-watering-screen/src/App.tsx"])).toBe(
      "export const App = () => <p>Water</p>;",
    );
  });

  it("commits only its own prototype's folder when two share the Session's worktree (#93)", async () => {
    const { worktree: watering, onOrigin } = await prototypeMade();
    const worktreesDir = path.dirname(path.dirname(watering.path));
    const project = path.join(path.dirname(worktreesDir), "plants");
    const settings = await prototypeWorktree(
      { worktreesDir, templateDir: PROTOTYPE_TEMPLATE, git },
      { purpose: "the settings screen", projectPath: project, sessionId: "7", folder: "the-settings-screen" },
    );
    writeFileSync(
      path.join(watering.prototype, "src", "App.tsx"),
      "export const App = () => <p>Water</p>;\n",
    );
    writeFileSync(
      path.join(settings.prototype, "src", "App.tsx"),
      "export const App = () => <p>Settings</p>;\n",
    );

    await savePrototype(git, settings, "the settings screen");

    const changed = await onOrigin(["show", "--name-only", "--format=%s", "riffbook/7"]);
    expect(changed.split("\n").filter(Boolean)).toEqual([
      "chore: the settings screen, as the prototype's Job wrote it",
      "prototypes/the-settings-screen/src/App.tsx",
    ]);
    // The watering screen's edit waits for its own Job's save.
    expect((await git(["status", "--porcelain"], watering.path)).trim()).toBe(
      "M prototypes/the-watering-screen/src/App.tsx",
    );
  });

  it("commits a file the Job deleted as deleted", async () => {
    const { worktree, onOrigin } = await prototypeMade();
    rmSync(path.join(worktree.prototype, "src", "App.tsx"));

    await savePrototype(git, worktree, "the watering screen");

    const files = (await onOrigin(["ls-tree", "-r", "--name-only", "riffbook/7"])).split("\n");
    expect(files).not.toContain("prototypes/the-watering-screen/src/App.tsx");
  });

  it("makes no commit when the Job wrote nothing new, and pushes what an earlier save could not", async () => {
    const { worktree, onOrigin } = await prototypeMade();
    writeFileSync(
      path.join(worktree.prototype, "src", "App.tsx"),
      "export function App() { return null; }\n",
    );
    const offline: RunGit = (args, cwd) =>
      args[0] === "push" ? Promise.reject(new Error("Could not resolve host: github.com")) : git(args, cwd);
    await expect(savePrototype(offline, worktree, "the watering screen")).rejects.toThrow(
      "Could not resolve host: github.com",
    );
    expect(await onOrigin(["log", "-1", "--format=%s", "riffbook/7"])).toBe(TEMPLATE_COMMIT);

    await savePrototype(git, worktree, "the watering screen");

    expect((await git(["log", "--format=%s"], worktree.path)).trim().split("\n").slice(0, 2)).toEqual([
      "chore: the watering screen, as the prototype's Job wrote it",
      TEMPLATE_COMMIT,
    ]);
    expect(await onOrigin(["rev-parse", "riffbook/7"])).toBe(
      (await git(["rev-parse", "HEAD"], worktree.path)).trim(),
    );
  });

  it("runs a stopped Job's last save and the worktree made again for the next one after each other, not at once", async () => {
    const { worktree, onOrigin } = await prototypeMade();
    const project = path.join(worktree.path, "..", "..", "..", "plants");
    writeFileSync(
      path.join(worktree.prototype, "src", "App.tsx"),
      "export function App() { return <p>Water</p>; }\n",
    );
    // Like git's index lock: a second git in the worktree while one runs there fails.
    const busy = new Set<string>();
    const locking: RunGit = async (args, cwd) => {
      if (busy.has(cwd)) throw new Error(`fatal: Unable to create '${cwd}/.git/index.lock': File exists.`);
      busy.add(cwd);
      try {
        return await git(args, cwd);
      } finally {
        busy.delete(cwd);
      }
    };
    const inTurn = worktreeQueue();

    await Promise.all([
      inTurn(worktree.path, () => savePrototype(locking, worktree, "the watering screen")),
      inTurn(worktree.path, () =>
        prototypeWorktree(
          {
            worktreesDir: path.dirname(path.dirname(worktree.path)),
            templateDir: PROTOTYPE_TEMPLATE,
            git: locking,
          },
          {
            purpose: "the watering screen again",
            projectPath: project,
            sessionId: "7",
            folder: "the-watering-screen",
          },
        ),
      ),
      inTurn(worktree.path, () => savePrototype(locking, worktree, "the watering screen again")),
    ]);

    expect(await onOrigin(["show", "riffbook/7:prototypes/the-watering-screen/src/App.tsx"])).toBe(
      "export function App() { return <p>Water</p>; }",
    );
  });

  /** A commit on origin's main, from another clone, as a merged pull request lands there. */
  const mergeOnGitHub = async (remote: string, file: string, text: string, subject: string) => {
    const elsewhere = path.join(tempDir(), "elsewhere");
    await git(["clone", remote, elsewhere], path.dirname(elsewhere));
    mkdirSync(path.dirname(path.join(elsewhere, file)), { recursive: true });
    writeFileSync(path.join(elsewhere, file), text);
    await git(["add", file], elsewhere);
    await git(["commit", "-m", subject], elsewhere);
    await git(["push", "origin", "main"], elsewhere);
    return (await git(["rev-parse", "HEAD"], elsewhere)).trim();
  };

  it('"pull in main" commits what the Job wrote, rebases the branch onto fresh main, past the hooks, and pushes it (#37)', async () => {
    const { worktree, onOrigin } = await prototypeMade();
    const remote = (await git(["remote", "get-url", "origin"], worktree.path)).trim();
    const merged = await mergeOnGitHub(remote, "src/reminders.ts", "export {};\n", "feat: reminders (#8)");
    writeFileSync(
      path.join(worktree.prototype, "src", "App.tsx"),
      "export function App() { return <p>Water</p>; }\n",
    );
    const hooks = path.join(worktree.path, "..", "hooks");
    mkdirSync(hooks);
    for (const hook of ["pre-commit", "pre-push", "pre-rebase"])
      writeFileSync(path.join(hooks, hook), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await git(["config", "core.hooksPath", hooks], worktree.path);

    expect(await pullInMain(git, worktree, "the watering screen", await headOf(git, worktree))).toEqual([
      "feat: reminders (#8)",
    ]);

    expect(await onOrigin(["log", "--format=%s", "riffbook/7"])).toBe(
      [
        "chore: the watering screen, as the prototype's Job wrote it",
        TEMPLATE_COMMIT,
        "feat: reminders (#8)",
        "init",
      ].join("\n"),
    );
    expect(await onOrigin(["rev-parse", "riffbook/7~2"])).toBe(merged);
    expect(readFileSync(path.join(worktree.path, "src", "reminders.ts"), "utf8")).toBe("export {};\n");
    expect((await git(["status", "--porcelain"], worktree.path)).trim()).toBe("");
  });

  it('"pull in main" brings in commits pushed straight to main, with no pull request, and names them (#77)', async () => {
    const { worktree, onOrigin } = await prototypeMade();
    const remote = (await git(["remote", "get-url", "origin"], worktree.path)).trim();
    await mergeOnGitHub(remote, "notes.md", "one\n", "chore: earlier push");
    const later = await mergeOnGitHub(remote, "more.md", "two\n", "chore: later merge");

    expect(await pullInMain(git, worktree, "the watering screen", await headOf(git, worktree))).toEqual([
      "chore: later merge",
      "chore: earlier push",
    ]);

    expect(await onOrigin(["rev-parse", "riffbook/7~1"])).toBe(later);
  });

  it('"pull in main" still names what came in to a second prototype whose branch the first one\'s pull already rebased (#93)', async () => {
    const { worktree: watering } = await prototypeMade();
    const worktreesDir = path.dirname(path.dirname(watering.path));
    const project = path.join(path.dirname(worktreesDir), "plants");
    const settings = await prototypeWorktree(
      { worktreesDir, templateDir: PROTOTYPE_TEMPLATE, git },
      { purpose: "the settings screen", projectPath: project, sessionId: "7", folder: "the-settings-screen" },
    );
    const wateringSince = await headOf(git, watering);
    const settingsSince = await headOf(git, settings);
    const remote = (await git(["remote", "get-url", "origin"], watering.path)).trim();
    await mergeOnGitHub(remote, "notes.md", "one\n", "chore: later merge");

    expect(await pullInMain(git, watering, "the watering screen", wateringSince)).toEqual([
      "chore: later merge",
    ]);
    expect(await pullInMain(git, settings, "the settings screen", settingsSince)).toEqual([
      "chore: later merge",
    ]);
    // Told from where it now has the branch, the next pull names nothing.
    expect(await pullInMain(git, settings, "the settings screen", await headOf(git, settings))).toEqual([]);
  });

  it("starts a prototype in its own folder in a worktree made before #93, leaving the old `prototype` folder as it was", async () => {
    const { worktree: watering, onOrigin } = await prototypeMade();
    // A Session from before #93 wrote its one prototype in `prototype`.
    mkdirSync(path.join(watering.path, "prototype"));
    writeFileSync(path.join(watering.path, "prototype", "App.tsx"), "export const App = () => <p>Old</p>;\n");
    await git(["add", "prototype"], watering.path);
    await git(["commit", "-m", "chore: the old prototype"], watering.path);
    await git(["push", "origin", "riffbook/7"], watering.path);
    const worktreesDir = path.dirname(path.dirname(watering.path));
    const project = path.join(path.dirname(worktreesDir), "plants");

    const again = await prototypeWorktree(
      { worktreesDir, templateDir: PROTOTYPE_TEMPLATE, git },
      { purpose: "the old screen", projectPath: project, sessionId: "7", folder: "the-old-screen" },
    );

    expect(readFileSync(path.join(again.prototype, "src", "App.tsx"), "utf8")).toBe(
      readFileSync(path.join(PROTOTYPE_TEMPLATE, "src", "App.tsx"), "utf8"),
    );
    expect(await onOrigin(["show", "riffbook/7:prototype/App.tsx"])).toBe(
      "export const App = () => <p>Old</p>;",
    );
  });

  it('"pull in main" with nothing new on main names none, and still pushes what the Job wrote (#77)', async () => {
    const { worktree, onOrigin } = await prototypeMade();
    writeFileSync(
      path.join(worktree.prototype, "src", "App.tsx"),
      "export function App() { return <p>Water</p>; }\n",
    );

    expect(await pullInMain(git, worktree, "the watering screen", await headOf(git, worktree))).toEqual([]);

    expect(await onOrigin(["show", "riffbook/7:prototypes/the-watering-screen/src/App.tsx"])).toBe(
      "export function App() { return <p>Water</p>; }",
    );
  });

  it('"pull in main" leaves the branch as it was, and says so, when main conflicts with it (#37)', async () => {
    const { worktree, onOrigin } = await prototypeMade();
    const remote = (await git(["remote", "get-url", "origin"], worktree.path)).trim();
    await mergeOnGitHub(
      remote,
      "prototypes/the-watering-screen/src/App.tsx",
      "export const App = () => null;\n",
      "feat: clash",
    );
    writeFileSync(path.join(worktree.prototype, "src", "App.tsx"), "export const App = () => <p>Mine</p>;\n");
    await savePrototype(git, worktree, "the watering screen");
    const before = await onOrigin(["rev-parse", "riffbook/7"]);

    await expect(
      pullInMain(git, worktree, "the watering screen", await headOf(git, worktree)),
    ).rejects.toThrow(
      /could not rebase the prototype's branch riffbook\/7 onto main, so it is left as it was/,
    );

    expect((await git(["rev-parse", "HEAD"], worktree.path)).trim()).toBe(before);
    expect(await onOrigin(["rev-parse", "riffbook/7"])).toBe(before);
    expect(readFileSync(path.join(worktree.prototype, "src", "App.tsx"), "utf8")).toBe(
      "export const App = () => <p>Mine</p>;\n",
    );
    expect((await git(["status", "--porcelain"], worktree.path)).trim()).toBe("");
  });

  it("goes on with a worktree's next git work after one fails", async () => {
    const inTurn = worktreeQueue();
    const failed = inTurn("/w", () => Promise.reject(new Error("push rejected")));
    const next = inTurn("/w", () => Promise.resolve("saved"));

    await expect(failed).rejects.toThrow("push rejected");
    expect(await next).toBe("saved");
  });
});
