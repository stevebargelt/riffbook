// "New project…" for real: the public GitHub repo (made by the owner's `gh`), its clone in
// `~/code`, and its pointer line in home's `AGENTS.md`.

import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";
import { BAD_REPO_NAME, isRepoName } from "../engine/repo-name";

/** Runs the GitHub CLI with `args` in `cwd`; resolves to its stdout, rejects with why it failed. */
export type RunGh = (args: string[], cwd: string) => Promise<string>;

/**
 * Creates a new Project named `name`: `gh repo create <name> --public --clone` in `codeDir`, then
 * the pointer line `- <name>: \`~/code/<name>\`, <repo URL>` at the end of `homeDir`'s `AGENTS.md`
 * (made if missing; a line already there is not added again). Refuses before touching GitHub when
 * `codeDir/<name>` exists or `isRepoName` refuses `name`.
 */
export function newProjectCreator(options: { codeDir: string; homeDir: string; gh: RunGh }) {
  const { codeDir, homeDir, gh } = options;
  const shown = (file: string) => {
    const relative = path.relative(homeDir, file);
    return relative.startsWith("..") || path.isAbsolute(relative) ? file : `~/${relative}`;
  };

  return async (name: string): Promise<ProjectRef> => {
    const folder = path.join(codeDir, name);
    if (!isRepoName(name)) throw new Error(`${JSON.stringify(name)}: ${BAD_REPO_NAME}`);
    if (exists(folder)) throw new Error(`${shown(folder)} already exists`);
    mkdirSync(codeDir, { recursive: true });

    const out = await gh(["repo", "create", name, "--public", "--clone"], codeDir);
    if (!exists(path.join(folder, ".git"))) {
      // The public repo is made, so trying again cannot finish: say what is left and how.
      throw new Error(
        `gh made the repo but did not clone it to ${shown(folder)}. To finish, run ` +
          `\`gh repo clone ${name} ${shown(folder)}\` and add its pointer line to ${shown(path.join(homeDir, "AGENTS.md"))}.`,
      );
    }
    const url = out.match(/https:\/\/\S+/)?.[0];
    addLine(path.join(homeDir, "AGENTS.md"), `- ${name}: \`${shown(folder)}\`${url ? `, ${url}` : ""}`);
    return { name, path: folder };
  };
}

/** Appends `line` to the file, on a line of its own, unless the file already has it. */
function addLine(file: string, line: string): void {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // No AGENTS.md yet: it is made.
  }
  if (text.split(/\r?\n/).includes(line)) return;
  appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
}

function exists(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}
