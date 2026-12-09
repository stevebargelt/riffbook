// The real app data, home's AGENTS.md, "New project…" and "Adopt repo…", against a temporary
// folder standing in for the disk.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRecord } from "../engine/adapters";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine } from "../engine/session-engine";
import discovery from "../playbooks/discovery.json";
import { createFakeAdapters } from "../engine/fakes";
import { githubRemote, githubRepoUrl, kitClone, repoAdopter, type RunTool } from "./adopt-repo";
import { fileAppData } from "./app-data";
import { homeApps } from "./home-agents";
import { newProjectCreator, type RunGh } from "./new-project";
import { inspectFolder } from "./project-folders";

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
    const home = tempDir();
    const recipes = path.join(home, "code", "recipes");
    mkdirSync(path.join(recipes, ".git"), { recursive: true });
    writeFileSync(path.join(home, "AGENTS.md"), "- recipes: `~/code/recipes`\n");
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
    writeFileSync(path.join(home, "AGENTS.md"), "- recipes: `~/code/recipes`\n");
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
      projects: { ...fakes.adapters.projects, apps: () => homeApps(home), inspect: inspectFolder },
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
    writeFileSync(path.join(home, "AGENTS.md"), "- side: `~/work/side`, https://github.com/owner/side\n");
    const engine = startEngine(root, home);
    engine.pickProject(side);

    const screen = engine.viewModel().screen;
    expect(screen.kind === "project" && screen.sessions.map((s) => s.title)).toEqual(["hello"]);
    expect(readFileSync(path.join(root, "added-folders.json"), "utf8")).toBe(JSON.stringify([side]));
  });

  it("lists each app with a pointer line whose folder exists, named as the line names it, and nothing else", () => {
    const home = tempDir();
    for (const name of ["recipes", "ledger", "scratch"])
      mkdirSync(path.join(home, "code", name, ".git"), { recursive: true });
    mkdirSync(path.join(home, "work", "side"), { recursive: true });
    writeFileSync(
      path.join(home, "AGENTS.md"),
      [
        "# Home",
        "",
        "- recipes: `~/code/recipes`, https://github.com/owner/recipes",
        "- Ledger app: `~/code/ledger`",
        `* side: \`${path.join(home, "work", "side")}\` (adopted)`,
        "- gone: `~/code/gone`, https://github.com/owner/gone",
        "- notes in `~/code/scratch` are not a pointer line",
        "Run `~/code/scratch` by hand.",
        "",
      ].join("\r\n"),
    );

    expect(homeApps(home)).toEqual([
      { name: "recipes", path: path.join(home, "code", "recipes") },
      { name: "Ledger app", path: path.join(home, "code", "ledger") },
      { name: "side", path: path.join(home, "work", "side") },
    ]);
  });

  it("lists the apps of an Apps table, as the Kit's create-home writes it", () => {
    const home = tempDir();
    mkdirSync(path.join(home, "code", "pocket"), { recursive: true });
    writeFileSync(
      path.join(home, "AGENTS.md"),
      "## Apps\n\n| App | Where |\n|---|---|\n| pocket | `~/code/pocket` |\n| (none yet) | |\n",
    );

    expect(homeApps(home)).toEqual([{ name: "pocket", path: path.join(home, "code", "pocket") }]);
  });

  it("lists nothing when home has no AGENTS.md", () => {
    expect(homeApps(tempDir())).toEqual([]);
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

describe('"New project…" on disk', () => {
  it("creates the public repo with gh, cloned into ~/code, and adds its pointer line to home's AGENTS.md", async () => {
    const home = tempDir();
    const codeDir = path.join(home, "code");
    writeFileSync(path.join(home, "AGENTS.md"), "# Home\n\n- recipes: `~/code/recipes`");
    const { gh, calls } = standInGh();

    const project = await newProjectCreator({ codeDir, homeDir: home, gh })("plants");

    expect(calls).toEqual([{ args: ["repo", "create", "plants", "--public", "--clone"], cwd: codeDir }]);
    expect(project).toEqual({ name: "plants", path: path.join(codeDir, "plants") });
    expect(readFileSync(path.join(home, "AGENTS.md"), "utf8")).toBe(
      "# Home\n\n- recipes: `~/code/recipes`\n- plants: `~/code/plants`, https://github.com/owner/plants\n",
    );
    expect(homeApps(home)).toEqual([project]);
  });

  it("makes home's AGENTS.md when there is none", async () => {
    const home = tempDir();
    const { gh } = standInGh();

    await newProjectCreator({ codeDir: path.join(home, "code"), homeDir: home, gh })("plants");

    expect(readFileSync(path.join(home, "AGENTS.md"), "utf8")).toBe(
      "- plants: `~/code/plants`, https://github.com/owner/plants\n",
    );
  });

  it("refuses before touching GitHub when ~/code/<name> exists, or the name is not one folder", async () => {
    const home = tempDir();
    const codeDir = path.join(home, "code");
    mkdirSync(path.join(codeDir, "recipes"), { recursive: true });
    const { gh, calls } = standInGh();
    const create = newProjectCreator({ codeDir, homeDir: home, gh });

    await expect(create("recipes")).rejects.toThrow("~/code/recipes already exists");
    for (const name of ["", "..", ".hidden", "a/b", "../escape", "-foo", "plants.git"]) {
      await expect(create(name)).rejects.toThrow("A repo name is 1 to 100 letters");
    }
    expect(calls).toEqual([]);
  });

  it("says why when gh fails or does not clone, and adds no pointer line", async () => {
    const home = tempDir();
    const codeDir = path.join(home, "code");

    const failing = newProjectCreator({ codeDir, homeDir: home, gh: standInGh({ fail: "HTTP 401" }).gh });
    await expect(failing("plants")).rejects.toThrow("HTTP 401");
    const noClone = newProjectCreator({ codeDir, homeDir: home, gh: standInGh({ clone: false }).gh });
    await expect(noClone("plants")).rejects.toThrow(
      "did not clone it to ~/code/plants. To finish, run `gh repo clone plants ~/code/plants` and add its pointer line to ~/AGENTS.md.",
    );

    expect(readdirSync(home)).toEqual(["code"]);
  });

  it("says how to finish when gh made the repo but failed to clone it", async () => {
    const home = tempDir();
    const codeDir = path.join(home, "code");
    const { gh, calls } = standInGh({ fail: "Permission denied (publickey)", made: true });

    await expect(newProjectCreator({ codeDir, homeDir: home, gh })("plants")).rejects.toThrow(
      "gh made the repo but did not clone it (Permission denied (publickey)). To finish, run " +
        "`gh repo clone plants ~/code/plants` and add its pointer line to ~/AGENTS.md.",
    );
    expect(calls.map((c) => c.args)).toEqual([
      ["repo", "create", "plants", "--public", "--clone"],
      ["repo", "view", "plants", "--json", "url"],
    ]);
    expect(readdirSync(home)).toEqual(["code"]);
  });

  it("says the repo and clone are made, and gives the line, when home's AGENTS.md cannot be written", async () => {
    const home = tempDir();
    const codeDir = path.join(home, "code");
    mkdirSync(path.join(home, "AGENTS.md"));

    await expect(newProjectCreator({ codeDir, homeDir: home, gh: standInGh().gh })("plants")).rejects.toThrow(
      "made the repo and its clone in ~/code/plants, but could not add its pointer line to ~/AGENTS.md (",
    );
    await expect(newProjectCreator({ codeDir, homeDir: home, gh: standInGh().gh })("ledger")).rejects.toThrow(
      "Add `- ledger: `~/code/ledger`, https://github.com/owner/ledger` to it yourself.",
    );
    expect(readdirSync(codeDir).sort()).toEqual(["ledger", "plants"]);
  });

  it("adds a pointer line once, after a last line with no newline or with CRLF, and without a URL when gh prints none", async () => {
    const home = tempDir();
    const codeDir = path.join(home, "code");
    const agents = path.join(home, "AGENTS.md");
    writeFileSync(agents, "# Home\r\n- plants: `~/code/plants`, https://github.com/owner/plants");
    const { gh } = standInGh();

    await newProjectCreator({ codeDir, homeDir: home, gh })("plants");
    expect(readFileSync(agents, "utf8")).toBe(
      "# Home\r\n- plants: `~/code/plants`, https://github.com/owner/plants",
    );

    const quiet: RunGh = async (args, cwd) => {
      mkdirSync(path.join(cwd, args[2]!, ".git"), { recursive: true });
      return "";
    };
    await newProjectCreator({ codeDir, homeDir: home, gh: quiet })("ledger");
    expect(readFileSync(agents, "utf8")).toBe(
      "# Home\r\n- plants: `~/code/plants`, https://github.com/owner/plants\n- ledger: `~/code/ledger`\n",
    );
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
      async (file, args) => {
        calls.push({ file, args });
        return answer();
      };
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

  /** A home with the Kit cloned at `~/code/stevieb-kit` (its installer a stand-in) and a clone at `~/work/side`. */
  function adoptHome(agents = "# Home\n") {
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
    writeFileSync(path.join(home, "AGENTS.md"), agents);
    return { home, installer, project: { name: "side", path: path.join(home, "work", "side") } };
  }

  /** Stands in for running the installer: records each run, and prints `output` or fails with `fail`. */
  function standInRun(options: { output?: string; fail?: string } = {}) {
    const runs: Array<{ file: string; args: string[]; cwd: string; env: Record<string, string> }> = [];
    const run: RunTool = async (file, args, { cwd, env }) => {
      runs.push({ file, args, cwd, env });
      if (options.fail) throw new Error(options.fail);
      return (
        options.output ?? "workflows: https://github.com/owner/side/pull/7\nlabel ready-for-agent: created\n"
      );
    };
    return { run, runs };
  }

  it("adds the pointer line, then runs the Kit's installer with AGENT_HELPERS at home's bin/, and returns its PR link", async () => {
    const { home, installer, project } = adoptHome();
    const { run, runs } = standInRun();

    const installed = await repoAdopter({ homeDir: home, run })(project, REMOTE);

    expect(readFileSync(path.join(home, "AGENTS.md"), "utf8")).toBe(
      "# Home\n- side: `~/work/side`, https://github.com/owner/side\n",
    );
    expect(runs).toEqual([
      {
        file: installer,
        args: ["side"],
        cwd: home,
        env: {
          AGENT_CLONE_ROOT: path.join(home, "work"),
          AGENT_HELPERS: path.join(home, "bin"),
          GH_PROMPT_DISABLED: "1",
        },
      },
    ]);
    expect(installed).toEqual({
      prUrl: "https://github.com/owner/side/pull/7",
      output: "workflows: https://github.com/owner/side/pull/7\nlabel ready-for-agent: created\n",
    });
    expect(homeApps(home)).toEqual([project]);
  });

  it("finds no PR link when the installer opened none", async () => {
    const { home, project } = adoptHome();
    const { run } = standInRun({ output: "workflows: up to date on origin/main\n" });

    expect((await repoAdopter({ homeDir: home, run })(project, REMOTE)).prUrl).toBeUndefined();
  });

  it("runs the installer from the Kit clone home's AGENTS.md names", async () => {
    const { home, project } = adoptHome();
    const kit = path.join(home, "src", "kit");
    writeFileSync(
      path.join(home, "AGENTS.md"),
      `## The Kit\n\nThe Kit's clone on this machine: \`${kit}\`.\n`,
    );
    const installer = path.join(kit, "runners", "github-actions", "bin", "install-agent-action");
    mkdirSync(path.dirname(installer), { recursive: true });
    writeFileSync(installer, "#!/bin/sh\n", { mode: 0o755 });
    const { run, runs } = standInRun();

    await repoAdopter({ homeDir: home, run })(project, REMOTE);

    expect(kitClone(home)).toBe(kit);
    expect(runs.map((r) => r.file)).toEqual([installer]);
  });

  it("changes nothing when the Kit's installer is missing, and says where it looked", async () => {
    const { home, installer, project } = adoptHome();
    rmSync(installer);
    const { run, runs } = standInRun();

    await expect(repoAdopter({ homeDir: home, run })(project, REMOTE)).rejects.toThrow(
      "the Kit's install-agent-action is not at ~/code/stevieb-kit/runners/github-actions/bin/install-agent-action.",
    );
    expect(runs).toEqual([]);
    expect(readFileSync(path.join(home, "AGENTS.md"), "utf8")).toBe("# Home\n");
  });

  it("says the pointer line is in and how to finish when the installer fails, and adds the line once on a retry", async () => {
    const { home, project } = adoptHome();

    await expect(
      repoAdopter({
        homeDir: home,
        run: standInRun({ fail: "push of ci/agent-runner failed; nothing opened" }).run,
      })(project, REMOTE),
    ).rejects.toThrow(
      "added its pointer line to ~/AGENTS.md, but install-agent-action failed (push of ci/agent-runner failed; nothing opened). To finish, run " +
        "`AGENT_CLONE_ROOT=~/work AGENT_HELPERS=~/bin ~/code/stevieb-kit/runners/github-actions/bin/install-agent-action side` in a terminal, or try again",
    );
    await repoAdopter({ homeDir: home, run: standInRun().run })(project, REMOTE);

    expect(readFileSync(path.join(home, "AGENTS.md"), "utf8")).toBe(
      "# Home\n- side: `~/work/side`, https://github.com/owner/side\n",
    );
  });

  it("runs nothing when home's AGENTS.md cannot be written", async () => {
    const { home, project } = adoptHome();
    rmSync(path.join(home, "AGENTS.md"));
    mkdirSync(path.join(home, "AGENTS.md"));
    const { run, runs } = standInRun();

    await expect(repoAdopter({ homeDir: home, run })(project, REMOTE)).rejects.toThrow(
      /^could not add its pointer line to ~\/AGENTS.md \(.*\); nothing was installed$/,
    );
    expect(runs).toEqual([]);
  });
});
