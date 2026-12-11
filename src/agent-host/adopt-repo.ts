// "Adopt repo…" for real: a local clone of a GitHub repo becomes a Project by getting its pointer
// line in the `## Apps` list of the home repo's `AGENTS.md` and the agent runner, installed by the Kit's `install-agent-action`.

import { readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import type { Installed, ProjectRef } from "../engine/adapters";
import { oneLine } from "../engine/repo-name";
import { homeApps, listApps, shownPath } from "./home-apps";

/**
 * Runs the program `file` with `args` in `cwd`, with `env` added to the environment; resolves to
 * what it printed, rejects with an Error saying why it failed.
 */
export type RunTool = (
  file: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> },
) => Promise<string>;

/** The installer, inside the Kit's clone. */
const INSTALLER = path.join("runners", "github-actions", "bin", "install-agent-action");

/** The repo a git remote URL names, as `https://github.com/<owner>/<repo>`; undefined when not on GitHub. */
export function githubRepoUrl(remote: string): string | undefined {
  const match = remote
    .trim()
    .match(
      /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
    );
  return match ? `https://github.com/${match[1]}/${match[2]}` : undefined;
}

/**
 * The GitHub repo the clone at `folder` pushes to (its `origin`, as the installer reads it), or
 * undefined: also for a folder inside a clone, which the installer cannot run on.
 */
export async function githubRemote(folder: string, run: RunTool): Promise<string | undefined> {
  if (!statSync(path.join(folder, ".git"), { throwIfNoEntry: false })) return undefined;
  try {
    return githubRepoUrl(
      await run("git", ["-C", folder, "remote", "get-url", "origin"], { cwd: folder, env: {} }),
    );
  } catch {
    return undefined;
  }
}

/**
 * Where the Kit's clone is: the one home's `AGENTS.md` (`agentsFile`) names ("The Kit's clone on
 * this machine: `<path>`", as the Kit's create-home writes it), else `~/code/stevieb-kit`.
 */
export function kitClone(homeDir: string, agentsFile: string): string {
  let text = "";
  try {
    text = readFileSync(agentsFile, "utf8");
  } catch {
    // No AGENTS.md: the default.
  }
  const named = text.match(/The Kit's clone on this machine: `([^`]+)`/)?.[1];
  const where = named ?? "~/code/stevieb-kit";
  return where.startsWith("~/") ? path.join(homeDir, where.slice(2)) : where;
}

/**
 * Adopts the clone `project` of the GitHub repo `remote`: reads what it is (its description) and
 * whether it is public with `gh repo view`, adds its pointer line as the last item of the
 * `## Apps` list in `homeRepo`'s `AGENTS.md` (once; see `homeApps`), then runs the Kit's
 * `install-agent-action <folder name>` with `AGENT_CLONE_ROOT` set to the clone's parent folder
 * and `AGENT_HELPERS` to home's `bin/` (`homeRepo/bin`). Refuses, writing nothing, when the
 * installer is not in the Kit's clone, `gh` cannot read the repo, home's `AGENTS.md` is missing or
 * has no Apps list, or the list already names another folder with the clone's name. Paths in
 * messages are shown from `homeDir` (`~`). Resolves to what the installer printed and the pull
 * request it names.
 */
export function repoAdopter(options: { homeDir: string; homeRepo: string; run: RunTool }) {
  const { homeDir, homeRepo, run } = options;
  const shown = (file: string) => shownPath(homeDir, file);
  const agents = path.join(homeRepo, "AGENTS.md");

  return async (project: ProjectRef, remote: string): Promise<Installed> => {
    const installer = path.join(kitClone(homeDir, agents), INSTALLER);
    if (!statSync(installer, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(
        `the Kit's install-agent-action is not at ${shown(installer)}. Clone the Kit there, or name its clone in ${shown(agents)}; nothing was changed`,
      );
    }
    const { whatItIs, visibility } = await aboutRepo(remote, run, homeDir);
    try {
      const apps = homeApps(agents, shown(agents));
      apps.add(
        apps.lineFor({ name: project.name, whatItIs, folder: shown(project.path), url: remote, visibility }),
      );
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(`could not add its pointer line to ${shown(agents)} (${why}); nothing was installed`, {
        cause: error,
      });
    }
    if (!listApps(agents, homeDir).some((listed) => listed.path === project.path)) {
      throw new Error(
        `${shown(agents)} already lists another app named ${project.name}; nothing was written or installed`,
      );
    }
    const app = path.basename(project.path);
    const env = {
      AGENT_CLONE_ROOT: path.dirname(project.path),
      AGENT_HELPERS: path.join(homeRepo, "bin"),
      GH_PROMPT_DISABLED: "1",
    };
    let output: string;
    try {
      output = await run(installer, [app], { cwd: homeDir, env });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(
        `added its pointer line to ${shown(agents)}, but install-agent-action failed (${why}). ` +
          `To finish, run \`AGENT_CLONE_ROOT=${shown(env.AGENT_CLONE_ROOT)} AGENT_HELPERS=${shown(env.AGENT_HELPERS)} ${shown(installer)} ${app}\` in a terminal, or try again`,
        { cause: error },
      );
    }
    return { prUrl: output.match(/https:\/\/github\.com\/\S+?\/pull\/\d+/)?.[0], output };
  };
}

/**
 * What GitHub says of the repo at `remote`, for its pointer line: its description on one line
 * (left out when it has none) and `Public` or `Private` (an internal repo is not public).
 * Rejects, saying nothing was changed, when `gh` cannot read it.
 */
async function aboutRepo(
  remote: string,
  run: RunTool,
  cwd: string,
): Promise<{ whatItIs: string | undefined; visibility: "Public" | "Private" }> {
  let about: { description?: unknown; visibility?: unknown };
  try {
    about = JSON.parse(
      await run("gh", ["repo", "view", remote, "--json", "description,visibility"], {
        cwd,
        env: { GH_PROMPT_DISABLED: "1" },
      }),
    ) as typeof about;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`gh could not read ${remote} (${why}); nothing was changed`, { cause: error });
  }
  const whatItIs = typeof about.description === "string" ? oneLine(about.description) : "";
  return {
    whatItIs: whatItIs === "" ? undefined : whatItIs,
    visibility: about.visibility === "PUBLIC" ? "Public" : "Private",
  };
}
