// A Session's prototype code: a git worktree of its Project, on its own branch, pushed with no PR
// and never merged. Each of the Session's prototypes is in a folder of its own in the worktree,
// `prototypes/<folder>`, started from Riffbook's prototype template.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { PrototypeRequest } from "../engine/adapters";

/** Runs git with `args` in `cwd`; resolves to its stdout, rejects with why it failed. */
export type RunGit = (args: string[], cwd: string) => Promise<string>;

/** Where one of a Session's prototypes lives: its Session's worktree, its folder there, its branch. */
export interface PrototypeWorktree {
  /** The Session's worktree, which all its prototypes share. */
  path: string;
  /** The prototype's own folder in it, `<path>/prototypes/<folder>`: the one place its Job writes. */
  prototype: string;
  branch: string;
}

/** The commit that starts a prototype from Riffbook's template. */
export const TEMPLATE_COMMIT = "chore: start the prototype from Riffbook's template";

/** The folder in the worktree that holds a folder for each prototype (#93). */
const PROTOTYPES_FOLDER = "prototypes";

/** The branch a prototype starts from, and is rebased onto when the owner says "pull in main". */
const MAIN = "main";

/** A Session's branch is `riffbook/<session>`; its worktree folder `riffbook-<session>`. */
const BRANCH_PREFIX = "riffbook/";
const FOLDER_PREFIX = "riffbook-";

/** Where git keeps local branches, and the branches `origin` had when it was last fetched. */
const LOCAL_REFS = "refs/heads/";
const ORIGIN_REFS = "refs/remotes/origin/";

/** Runs git with `args` in `cwd`, waiting for it; returns its stdout, throws when it fails. */
export type RunGitSync = (args: string[], cwd: string) => string;

/**
 * The Session ids an earlier Session's prototype has taken in the Project at `projectPath`,
 * whatever the app data holds: its worktree folder in `<worktreesDir>/<app>`, its local branch, or
 * its branch on `origin` as last fetched (a fresh clone has them all). Each once, in no set order.
 * When git fails, the folders alone.
 */
export function takenSessionIds(
  options: { worktreesDir: string; git: RunGitSync },
  projectPath: string,
): string[] {
  const ids = new Set<string>();
  const folders = path.join(options.worktreesDir, path.basename(projectPath));
  for (const name of exists(folders) ? readdirSync(folders) : [])
    if (name.startsWith(FOLDER_PREFIX)) ids.add(name.slice(FOLDER_PREFIX.length));
  const branchRefs = [`${LOCAL_REFS}${BRANCH_PREFIX}`, `${ORIGIN_REFS}${BRANCH_PREFIX}`];
  let refs = "";
  try {
    refs = options.git(["for-each-ref", "--format=%(refname)", ...branchRefs], projectPath);
  } catch {
    // Not a clone git can read: then no prototype can be made there either.
  }
  for (const ref of refs.split("\n").map((line) => line.trim())) {
    const under = branchRefs.find((prefix) => ref.startsWith(prefix));
    if (under) ids.add(ref.slice(under.length));
  }
  return [...ids];
}

/**
 * The Session's prototype worktree, `<worktreesDir>/<app>/riffbook-<session>` on branch
 * `riffbook/<session>`, where `<app>` is the Project's folder name. Made from `origin`'s `main`,
 * fetched just before, the first time (or from the branch, if it is already there), reused after
 * that, and pushed to the Project's `origin` with its upstream set. While it has no folder for this
 * prototype, the files of `templateDir` are copied there; while its branch has none, it is
 * committed. Another prototype's folder in the same worktree is left as it is. Rejects with git's reason
 * when a step fails, and, making no worktree, when `origin` has the branch but this clone has
 * neither it nor the worktree: an earlier Session's, which it never takes over (#78).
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
    if (!hasBranch) {
      // `main` to start from, and every Session's branch on `origin`, so that this one never takes
      // over an earlier Session's and the next new Session is numbered past them all (#78).
      await git(
        ["fetch", "origin", MAIN, `+refs/heads/${BRANCH_PREFIX}*:${ORIGIN_REFS}${BRANCH_PREFIX}*`],
        request.projectPath,
      );
      const onOrigin = await git(
        ["rev-parse", "--verify", "--quiet", `${ORIGIN_REFS}${branch}`],
        request.projectPath,
      ).then(
        () => true,
        () => false,
      );
      if (onOrigin)
        throw new Error(
          `origin already has the branch ${branch}, from an earlier Session, so Riffbook leaves it alone: start a new Session for this prototype`,
        );
    }
    await git(
      hasBranch
        ? ["worktree", "add", folder, branch]
        : ["worktree", "add", "--no-track", "-b", branch, folder, `origin/${MAIN}`],
      request.projectPath,
    );
  }
  if (!exists(worktree.prototype)) copyTemplate(templateDir, worktree.prototype);
  // Committed while the branch has no folder for it yet: also after a copy whose commit failed.
  const own = inWorktree(worktree);
  const committed = await git(["ls-tree", "--name-only", "HEAD", "--", own], folder);
  if (committed.trim() === "") {
    await git(["add", "--", own], folder);
    // Riffbook's own commit, so the Project's commit hooks (a linter, say) do not judge it.
    await git(["commit", "--no-verify", "-m", TEMPLATE_COMMIT, "--", own], folder);
  }
  await git(["push", "--set-upstream", "origin", branch], folder);
  return worktree;
}

/**
 * Commits everything its Job has written, changed or deleted in the prototype's own folder
 * (what the template's `.gitignore` leaves out aside), if anything, as Riffbook's own commit for
 * `purpose`, and pushes the branch to `origin`, so it also pushes what an earlier save could not.
 * Rejects with git's reason when a step fails.
 */
export async function savePrototype(
  git: RunGit,
  worktree: PrototypeWorktree,
  purpose: string,
): Promise<void> {
  await commitPrototype(git, worktree, purpose);
  // Pushed at the end of each of the Job's turns: the Project's pre-push hook (its whole check,
  // say) would slow every turn and refuse a prototype that is not the Project's code.
  await git(["push", "--no-verify", "origin", worktree.branch], worktree.path);
}

/** The commit the worktree's branch is at: a `since` for a later `pullInMain`. */
export async function headOf(git: RunGit, worktree: PrototypeWorktree): Promise<string> {
  return (await git(["rev-parse", "HEAD"], worktree.path)).trim();
}

/**
 * "Pull in main": commits what its Job has written, as `savePrototype` does, rebases the branch
 * onto `origin`'s `main`, fetched just before, and pushes it in place of the branch `origin` had.
 * Resolves to the subjects of the commits on `main` that `since` (by default the branch as it is)
 * lacked, newest first, however they got there (a merged pull request or a push straight to
 * `main`): none when it had nothing new. `since` is where this prototype's Job last had the branch
 * (`headOf`): another prototype's pull in the same worktree may have rebased it already (#93).
 * A rebase that stops on a conflict is undone, leaving the branch as it was, and rejects saying so.
 * Rejects with git's reason when another step fails.
 */
export async function pullInMain(
  git: RunGit,
  worktree: PrototypeWorktree,
  purpose: string,
  since = "HEAD",
): Promise<string[]> {
  const { path: folder, branch } = worktree;
  await commitPrototype(git, worktree, purpose);
  await git(["fetch", "origin", MAIN], folder);
  const lacked = await git(["log", "--format=%s", `${since}..origin/${MAIN}`], folder);
  try {
    // Past the Project's pre-rebase hook, as Riffbook's commits are past its other hooks; a file
    // the Job writes in the meantime is stashed and put back.
    await git(["rebase", "--no-verify", "--autostash", `origin/${MAIN}`], folder);
  } catch (error) {
    await git(["rebase", "--abort"], folder).catch(() => {});
    throw new Error(
      `git could not rebase the prototype's branch ${branch} onto ${MAIN}, so it is left as it was: ${errorText(error)}`,
    );
  }
  // The rebased branch replaces the one on `origin`, unless something else pushed there since.
  await git(["push", "--no-verify", "--force-with-lease", "origin", branch], folder);
  return lacked.split("\n").filter((subject) => subject.trim() !== "");
}

/**
 * Commits everything its Job has written, changed or deleted in the prototype's own folder, if
 * anything: another prototype's folder is its own Job's to commit.
 */
async function commitPrototype(git: RunGit, worktree: PrototypeWorktree, purpose: string): Promise<void> {
  const folder = worktree.path;
  const own = inWorktree(worktree);
  await git(["add", "--all", "--", own], folder);
  const staged = await git(["diff", "--cached", "--name-only", "--", own], folder);
  if (staged.trim() !== "")
    // Riffbook's own commit, so the Project's commit hooks (a linter, say) do not judge it.
    await git(
      [
        "commit",
        "--no-verify",
        "-m",
        `chore: ${oneLine(purpose)}, as the prototype's Job wrote it`,
        "--",
        own,
      ],
      folder,
    );
}

/** The prototype's own folder, as git names it in the worktree: `prototypes/<folder>`. */
function inWorktree(worktree: PrototypeWorktree): string {
  return path.relative(worktree.path, worktree.prototype).split(path.sep).join("/");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
 * the prototype's own folder in it, `prototypes/<folder>`, and its branch.
 */
export function prototypeWorktreeOf(
  worktreesDir: string,
  of: Pick<PrototypeRequest, "projectPath" | "sessionId" | "folder">,
): PrototypeWorktree {
  const folder = path.join(worktreesDir, path.basename(of.projectPath), `riffbook-${of.sessionId}`);
  return {
    path: folder,
    prototype: path.join(folder, PROTOTYPES_FOLDER, of.folder),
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
