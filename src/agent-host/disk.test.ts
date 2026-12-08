// The real app data and Project scan, against a temporary folder standing in for the disk.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRecord } from "../engine/adapters";
import { createSessionEngine } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import { fileAppData } from "./app-data";
import { inspectFolder, scanRepos } from "./project-folders";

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

  it("keeps a Session and its transcript across a restart of the engine on real files", () => {
    const root = tempDir();
    const code = tempDir();
    mkdirSync(path.join(code, "recipes", ".git"), { recursive: true });
    const start = () => {
      const fakes = createFakeAdapters({ startAt: 1_000 });
      const adapters = {
        ...fakes.adapters,
        appData: fileAppData(root),
        projects: { ...fakes.adapters.projects, scan: () => scanRepos(code), inspect: inspectFolder },
      };
      return createSessionEngine(adapters);
    };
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
