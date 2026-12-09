// "New project…" for real: the public GitHub repo (made by the owner's `gh`), its clone in
// `~/code`, and its pointer line in the `## Apps` list of the home repo's `AGENTS.md`.

import { mkdirSync, statSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";
import { BAD_REPO_NAME, isRepoName, NO_WHAT_IT_IS, oneLine } from "../engine/repo-name";
import { homeApps } from "./home-apps";

/** Runs the GitHub CLI with `args` in `cwd`; resolves to its stdout, rejects with why it failed. */
export type RunGh = (args: string[], cwd: string) => Promise<string>;

/**
 * Creates a new Project named `name`, described as `whatItIs`: `gh repo create <name> --public
 * --clone --description <whatItIs>` in `codeDir`, then its pointer line as the last item of the
 * `## Apps` list in `homeRepo`'s `AGENTS.md` (see `homeApps`). Refuses before touching GitHub when
 * `isRepoName` refuses `name`, `whatItIs` is blank, `codeDir/<name>` exists, or home's `AGENTS.md`
 * is missing or has no Apps list. When `gh` fails, `gh repo view` tells whether the repo was made
 * anyway; if so, the error says how to finish. Paths in messages are shown from `homeDir` (`~`).
 */
export function newProjectCreator(options: {
  codeDir: string;
  homeDir: string;
  homeRepo: string;
  gh: RunGh;
}) {
  const { codeDir, homeDir, homeRepo, gh } = options;
  const shown = (file: string) => {
    const relative = path.relative(homeDir, file);
    return relative.startsWith("..") || path.isAbsolute(relative) ? file : `~/${relative}`;
  };

  return async (name: string, whatItIsText: string): Promise<ProjectRef> => {
    const folder = path.join(codeDir, name);
    const whatItIs = oneLine(whatItIsText);
    if (!isRepoName(name)) throw new Error(`${JSON.stringify(name)}: ${BAD_REPO_NAME}`);
    if (whatItIs === "") throw new Error(NO_WHAT_IT_IS);
    if (exists(folder)) throw new Error(`${shown(folder)} already exists`);
    const agents = path.join(homeRepo, "AGENTS.md");
    const apps = homeApps(agents, shown(agents));
    mkdirSync(codeDir, { recursive: true });

    // Once the public repo is made, trying again cannot finish: say what is left and how.
    const unfinished = (why: string) =>
      new Error(
        `${why}. To finish, run \`gh repo clone ${name} ${shown(folder)}\` and add its pointer line ` +
          `to the \`## Apps\` list in ${shown(agents)}.`,
      );

    let out: string;
    try {
      out = await gh(["repo", "create", name, "--public", "--clone", "--description", whatItIs], codeDir);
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
    if (!url) {
      throw new Error(
        `made the repo and its clone in ${shown(folder)}, but gh did not say the repo's URL. ` +
          `Add its pointer line to the \`## Apps\` list in ${shown(agents)} yourself.`,
      );
    }
    const line = apps.lineFor({ name, whatItIs, folder: shown(folder), url, visibility: "Public" });
    try {
      apps.add(line);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(
        `made the repo and its clone in ${shown(folder)}, but could not add its pointer line to ${shown(agents)} ` +
          `(${why}). Add \`${line}\` to its \`## Apps\` list yourself.`,
      );
    }
    return { name, path: folder };
  };
}

function exists(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}
