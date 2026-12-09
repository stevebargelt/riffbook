// The real app data and Project scan, against a temporary folder standing in for the disk.

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRecord } from "../engine/adapters";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine } from "../engine/session-engine";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters } from "../engine/fakes";
import { fileAppData } from "./app-data";
import { newProjectCreator, type RunGh } from "./new-project";
import { inspectFolder, scanRepos } from "./project-folders";
import { prototypeWorktree, TEMPLATE_COMMIT, type RunGit } from "./prototype-worktree";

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
    fileAppData(root).setAddedFolders(["/Volumes/work/side"]);

    const reopened = fileAppData(root);

    expect(reopened.sessions("/Users/owner/code/recipes")).toEqual([record()]);
    expect(reopened.sessions("/Users/owner/code/ledger")).toHaveLength(1);
    expect(reopened.addedFolders()).toEqual(["/Volumes/work/side"]);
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
    expect(appData.addedFolders()).toEqual([]);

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
    const { transcript: _dropped, ...noTranscript } = record({ id: "2" });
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
    const code = tempDir();
    mkdirSync(path.join(code, "recipes", ".git"), { recursive: true });
    const dir = path.join(root, "projects", encodeURIComponent(path.join(code, "recipes")));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "1.json"), "{ not json");
    const engine = startEngine(root, code);

    engine.pickProject(path.join(code, "recipes"));
    engine.newSession();

    expect(engine.viewModel().screen).toMatchObject({ kind: "session", session: { id: "2" } });
    expect(readFileSync(path.join(dir, "1.json"), "utf8")).toBe("{ not json");
  });

  it("keeps a Session and its transcript across a restart of the engine on real files", () => {
    const root = tempDir();
    const code = tempDir();
    mkdirSync(path.join(code, "recipes", ".git"), { recursive: true });
    const start = () => startEngine(root, code);
    const first = start();
    first.pickProject(path.join(code, "recipes"));
    first.newSession();
    first.typedTurn("kept on disk");

    const engine = start();
    engine.pickProject(path.join(code, "recipes"));
    engine.openSession("1");

    const screen = engine.viewModel().screen;
    expect(screen.kind === "session" && screen.interview.entries.map((e) => e.text)).toEqual([
      "kept on disk",
    ]);
  });
});

/** An engine on the real app data under `root` and the real scan of `code`; the rest are fakes. */
function startEngine(root: string, code: string) {
  const fakes = createFakeAdapters({ startAt: 1_000 });
  return createSessionEngine(
    {
      ...fakes.adapters,
      appData: fileAppData(root),
      projects: { ...fakes.adapters.projects, scan: () => scanRepos(code), inspect: inspectFolder },
    },
    parsePlaybook(discovery),
  );
}

describe("Projects on disk", () => {
  it("lists the folders under ~/code that hold a .git, and nothing else", () => {
    const code = tempDir();
    mkdirSync(path.join(code, "recipes", ".git"), { recursive: true });
    mkdirSync(path.join(code, "worktree-app"), { recursive: true });
    writeFileSync(path.join(code, "worktree-app", ".git"), "gitdir: elsewhere");
    mkdirSync(path.join(code, "notes"), { recursive: true });
    writeFileSync(path.join(code, "README.md"), "");

    expect(scanRepos(code).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "recipes", path: path.join(code, "recipes") },
      { name: "worktree-app", path: path.join(code, "worktree-app") },
    ]);
  });

  it("lists nothing when ~/code is missing", () => {
    expect(scanRepos(path.join(tempDir(), "code"))).toEqual([]);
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
  const gh: RunGh = async (args, cwd) => {
    calls.push({ args, cwd });
    if (args[1] === "view") {
      if (!repos.has(args[2]!)) throw new Error("GraphQL: Could not resolve to a Repository");
      return "{}";
    }
    if (options.fail === undefined || options.made) repos.add(args[2]!);
    if (options.fail) throw new Error(options.fail);
    if (options.clone !== false) mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
    return `https://github.com/owner/${args[2]}\n`;
  };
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
    expect(scanRepos(codeDir).map((p) => p.name)).toEqual(["plants"]);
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
    const gh: RunGh = async (args, cwd) => {
      mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
      rmSync(agentsFile, { force: true, recursive: true });
      mkdirSync(agentsFile);
      return `https://github.com/owner/${args[2]}\n`;
    };

    const failure = newProjectCreator({ codeDir, homeDir: home, homeRepo, gh })("plants", "A plant log");

    await expect(failure).rejects.toThrow(
      "made the repo and its clone in ~/code/plants, but could not add its pointer line to ~/code/home/AGENTS.md (",
    );
    await expect(failure).rejects.toThrow(
      "Add `- plants (A plant log): `~/code/plants`. Clone from git@github.com:owner/plants.git if missing. Public.` " +
        "to its `## Apps` list yourself.",
    );
    expect(scanRepos(codeDir).map((p) => p.name)).toEqual(["plants"]);
  });

  it("says the repo and clone are made, and adds no line, when gh prints no URL for the remote", async () => {
    const { home, codeDir, homeRepo, agentsFile } = homeWithRepo();
    const quiet: RunGh = async (args, cwd) => {
      mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
      return "";
    };

    await expect(
      newProjectCreator({ codeDir, homeDir: home, homeRepo, gh: quiet })("plants", "A plant log"),
    ).rejects.toThrow(
      "made the repo and its clone in ~/code/plants, but gh did not say the repo's URL. " +
        "Add its pointer line to the `## Apps` list in ~/code/home/AGENTS.md yourself.",
    );
    expect(readFileSync(agentsFile, "utf8")).toBe(HOME_AGENTS);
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
      { purpose: "the watering screen", projectPath: project, sessionId: "7" },
    );

    const folder = path.join(worktreesDir, "plants", "riffbook-7");
    expect(made).toEqual({ path: folder, prototype: path.join(folder, "prototype"), branch: "riffbook/7" });
    expect((await git(["branch", "--show-current"], made.path)).trim()).toBe("riffbook/7");
    // Pushed: main, and the template's commit on top.
    expect((await git(["--git-dir", remote, "rev-parse", "riffbook/7~1"], project)).trim()).toBe(
      (await git(["rev-parse", "main"], project)).trim(),
    );
    expect((await git(["rev-parse", "--abbrev-ref", "@{upstream}"], made.path)).trim()).toBe(
      "origin/riffbook/7",
    );
  });

  it("starts the prototype from Riffbook's template, in the worktree's prototype folder, committed and pushed", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();

    const made = await prototypeWorktree(
      { worktreesDir, templateDir, git },
      { purpose: "the watering screen", projectPath: project, sessionId: "7" },
    );

    const pushed = (await git(["--git-dir", remote, "ls-tree", "-r", "--name-only", "riffbook/7"], project))
      .trim()
      .split("\n");
    expect(pushed).toEqual(
      expect.arrayContaining([
        "README.md",
        "prototype/.gitignore",
        "prototype/index.html",
        "prototype/package.json",
        "prototype/riffbook-plugin.js",
        "prototype/src/App.tsx",
        "prototype/src/main.tsx",
        "prototype/vite.config.ts",
      ]),
    );
    expect(pushed).not.toContain("prototype/gitignore");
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
    const request = { purpose: "the watering screen", projectPath: project, sessionId: "7" };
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
    const request = { purpose: "the watering screen", projectPath: project, sessionId: "7" };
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
      { purpose: "the watering screen", projectPath: project, sessionId: "7" },
    );

    expect((await git(["--git-dir", remote, "log", "-1", "--format=%s", "riffbook/7"], project)).trim()).toBe(
      TEMPLATE_COMMIT,
    );
  });

  it("reuses the worktree the next time, pushing what was committed in it", async () => {
    const { remote, project, worktreesDir, templateDir } = await plantsRepo();
    const request = { purpose: "the watering screen", projectPath: project, sessionId: "7" };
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
        { purpose: "p", projectPath: project, sessionId: "7" },
      ),
    ).rejects.toThrow(/origin/);
  });
});
