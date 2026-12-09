// A Session's prototype code: a git worktree of its Project, on its own branch, pushed with no PR
// and never merged.

import { statSync } from "node:fs";
import * as path from "node:path";
import type { PrototypeRequest } from "../engine/adapters";

/** Runs git with `args` in `cwd`; resolves to its stdout, rejects with why it failed. */
export type RunGit = (args: string[], cwd: string) => Promise<string>;

/** Where a Session's prototype code lives, and the branch it is on. */
export interface PrototypeWorktree {
  path: string;
  branch: string;
}

/**
 * The Session's prototype worktree, `<worktreesDir>/<app>/riffbook-<session>` on branch
 * `riffbook/<session>`, where `<app>` is the Project's folder name. Made from the Project's
 * checked-out commit the first time (or from the branch, if it is already there), reused after
 * that, and pushed to the Project's `origin` with its upstream set. Rejects with git's reason
 * when a step fails.
 */
export async function prototypeWorktree(
  options: { worktreesDir: string; git: RunGit },
  request: PrototypeRequest,
): Promise<PrototypeWorktree> {
  const { worktreesDir, git } = options;
  const { path: folder, branch } = prototypeWorktreeOf(worktreesDir, request);
  if (!exists(folder)) {
    const hasBranch = await git(
      ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
      request.projectPath,
    ).then(
      () => true,
      () => false,
    );
    await git(
      hasBranch ? ["worktree", "add", folder, branch] : ["worktree", "add", "-b", branch, folder],
      request.projectPath,
    );
  }
  await git(["push", "--set-upstream", "origin", branch], folder);
  return { path: folder, branch };
}

/** Where the Session's prototype worktree is (or will be), `<worktreesDir>/<app>/riffbook-<session>`, and its branch. */
export function prototypeWorktreeOf(
  worktreesDir: string,
  of: Pick<PrototypeRequest, "projectPath" | "sessionId">,
): PrototypeWorktree {
  return {
    path: path.join(worktreesDir, path.basename(of.projectPath), `riffbook-${of.sessionId}`),
    branch: `riffbook/${of.sessionId}`,
  };
}

function exists(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}
