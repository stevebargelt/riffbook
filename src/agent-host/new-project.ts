// "New project…" for real: the public GitHub repo (made by the owner's `gh`), its clone in
// `~/code`, and its pointer line in home's `AGENTS.md`.

import { mkdirSync, statSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";
import { BAD_REPO_NAME, isRepoName } from "../engine/repo-name";
import { addPointerLine, homeAgents, pointerLine, shownPath } from "./home-agents";

/** Runs the GitHub CLI with `args` in `cwd`; resolves to its stdout, rejects with why it failed. */
export type RunGh = (args: string[], cwd: string) => Promise<string>;

/**
 * Creates a new Project named `name`: `gh repo create <name> --public --clone` in `codeDir`, then
 * the pointer line `- <name>: \`~/code/<name>\`, <repo URL>` at the end of `homeDir`'s `AGENTS.md`
 * (made if missing; a line already there is not added again). Refuses before touching GitHub when
 * `codeDir/<name>` exists or `isRepoName` refuses `name`. When `gh` fails, `gh repo view` tells
 * whether the repo was made anyway; if so, the error says how to finish.
 */
export function newProjectCreator(options: { codeDir: string; homeDir: string; gh: RunGh }) {
  const { codeDir, homeDir, gh } = options;
  const shown = (file: string) => shownPath(homeDir, file);

  return async (name: string): Promise<ProjectRef> => {
    const folder = path.join(codeDir, name);
    if (!isRepoName(name)) throw new Error(`${JSON.stringify(name)}: ${BAD_REPO_NAME}`);
    if (exists(folder)) throw new Error(`${shown(folder)} already exists`);
    mkdirSync(codeDir, { recursive: true });

    const agents = homeAgents(homeDir);
    // Once the public repo is made, trying again cannot finish: say what is left and how.
    const unfinished = (why: string) =>
      new Error(
        `${why}. To finish, run \`gh repo clone ${name} ${shown(folder)}\` and add its pointer line to ${shown(agents)}.`,
      );

    let out: string;
    try {
      out = await gh(["repo", "create", name, "--public", "--clone"], codeDir);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      const made = await gh(["repo", "view", name, "--json", "url"], codeDir).then(
        () => true,
        () => false,
      );
      if (made) throw unfinished(`gh made the repo but did not clone it (${why})`);
      throw error;
    }
    if (!exists(path.join(folder, ".git"))) {
      throw unfinished(`gh made the repo but did not clone it to ${shown(folder)}`);
    }
    const url = out.match(/https:\/\/\S+/)?.[0];
    const line = pointerLine(homeDir, name, folder, url);
    try {
      addPointerLine(homeDir, line);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(
        `made the repo and its clone in ${shown(folder)}, but could not add its pointer line to ${shown(agents)} ` +
          `(${why}). Add \`${line}\` to it yourself.`,
      );
    }
    return { name, path: folder };
  };
}

function exists(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}
