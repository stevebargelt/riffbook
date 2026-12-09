// A Session's prototype code: a git worktree of its Project, on its own branch, pushed with no PR
// and never merged. The prototype itself is in the worktree's `prototype` folder, started from
// Riffbook's prototype template.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { PrototypeRequest } from "../engine/adapters";

/** Runs git with `args` in `cwd`; resolves to its stdout, rejects with why it failed. */
export type RunGit = (args: string[], cwd: string) => Promise<string>;

/** Where a Session's prototype code lives, and the branch it is on. */
export interface PrototypeWorktree {
  /** The worktree. */
  path: string;
  /** The prototype's folder in it, `<path>/prototype`: the one place its Job writes. */
  prototype: string;
  branch: string;
}

/** The commit that starts a prototype from Riffbook's template. */
export const TEMPLATE_COMMIT = "chore: start the prototype from Riffbook's template";

/** The prototype's folder in the worktree. */
const PROTOTYPE_FOLDER = "prototype";

/**
 * The Session's prototype worktree, `<worktreesDir>/<app>/riffbook-<session>` on branch
 * `riffbook/<session>`, where `<app>` is the Project's folder name. Made from the Project's
 * checked-out commit the first time (or from the branch, if it is already there), reused after
 * that, and pushed to the Project's `origin` with its upstream set. While it has no `prototype`
 * folder, the files of `templateDir` are copied there; while its branch has none, it is committed. Rejects with git's reason
 * when a step fails.
 */
export async function prototypeWorktree(
  options: { worktreesDir: string; templateDir: string; git: RunGit },
  request: PrototypeRequest,
): Promise<PrototypeWorktree> {
  const { worktreesDir, templateDir, git } = options;
  const worktree = prototypeWorktreeOf(worktreesDir, request);
  const { path: folder, branch } = worktree;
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
  if (!exists(worktree.prototype)) copyTemplate(templateDir, worktree.prototype);
  // Committed while the branch has no `prototype` yet: also after a copy whose commit failed.
  const committed = await git(["ls-tree", "--name-only", "HEAD", "--", PROTOTYPE_FOLDER], folder);
  if (committed.trim() === "") {
    await git(["add", "--", PROTOTYPE_FOLDER], folder);
    // Riffbook's own commit, so the Project's commit hooks (a linter, say) do not judge it.
    await git(["commit", "--no-verify", "-m", TEMPLATE_COMMIT], folder);
  }
  await git(["push", "--set-upstream", "origin", branch], folder);
  return worktree;
}

/**
 * Commits everything its Job has written, changed or deleted in the worktree's `prototype` folder
 * (what the template's `.gitignore` leaves out aside), if anything, as Riffbook's own commit for
 * `purpose`, and pushes the branch to `origin`, so it also pushes what an earlier save could not.
 * Rejects with git's reason when a step fails.
 */
export async function savePrototype(
  git: RunGit,
  worktree: PrototypeWorktree,
  purpose: string,
): Promise<void> {
  const { path: folder, branch } = worktree;
  await git(["add", "--all", "--", PROTOTYPE_FOLDER], folder);
  const staged = await git(["diff", "--cached", "--name-only", "--", PROTOTYPE_FOLDER], folder);
  if (staged.trim() !== "")
    // Riffbook's own commit, so the Project's commit hooks (a linter, say) do not judge it.
    await git(
      ["commit", "--no-verify", "-m", `chore: ${oneLine(purpose)}, as the prototype's Job wrote it`],
      folder,
    );
  // Pushed at the end of each of the Job's turns: the Project's pre-push hook (its whole check,
  // say) would slow every turn and refuse a prototype that is not the Project's code.
  await git(["push", "--no-verify", "origin", branch], folder);
}

/**
 * Runs git work on a worktree, `work`, once the work queued on that same worktree before it has
 * settled, so two Jobs' saves, or a stopped Job's last save and its successor making the worktree,
 * never run git there at once (and fail on its index lock).
 */
export type WorktreeQueue = <T>(worktreePath: string, work: () => Promise<T>) => Promise<T>;

/** A WorktreeQueue: one for all of Riffbook's prototypes. */
export function worktreeQueue(): WorktreeQueue {
  const last = new Map<string, Promise<unknown>>();
  return (worktreePath, work) => {
    const done = (last.get(worktreePath) ?? Promise.resolve()).then(work, work);
    const tail = done.then(
      () => {},
      () => {},
    );
    last.set(worktreePath, tail);
    void tail.then(() => {
      if (last.get(worktreePath) === tail) last.delete(worktreePath);
    });
    return done;
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Where the Session's prototype worktree is (or will be), `<worktreesDir>/<app>/riffbook-<session>`,
 * the prototype's folder in it, and its branch.
 */
export function prototypeWorktreeOf(
  worktreesDir: string,
  of: Pick<PrototypeRequest, "projectPath" | "sessionId">,
): PrototypeWorktree {
  const folder = path.join(worktreesDir, path.basename(of.projectPath), `riffbook-${of.sessionId}`);
  return {
    path: folder,
    prototype: path.join(folder, PROTOTYPE_FOLDER),
    branch: `riffbook/${of.sessionId}`,
  };
}

/**
 * Copies the template's files into `to`. Its `gitignore` becomes `.gitignore`: the template ships
 * it without the dot so that packaging keeps it. Read file by file, as a template inside the
 * packaged app's `app.asar` can only be.
 */
function copyTemplate(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name === "gitignore" ? ".gitignore" : entry.name);
    if (entry.isDirectory()) copyTemplate(source, target);
    else writeFileSync(target, readFileSync(source));
  }
}

function exists(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}
