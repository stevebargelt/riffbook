// The one rule for a "New project…" name, shared by the Session engine (which refuses it on
// screen) and the agent host (which refuses it again before running `gh`).

/**
 * Letters, digits, `-`, `_` and `.`, at most 100: what GitHub keeps as typed. Not starting with
 * `.` (the `~/code` scan skips dot-folders) or `-` (`gh` would read it as a flag), and not ending
 * in `.git` (GitHub does not keep that suffix, so the clone would land elsewhere).
 */
const REPO_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

export const BAD_REPO_NAME =
  "A repo name is 1 to 100 letters, digits, '-', '_' or '.', does not start with '.' or '-', and does not end in '.git'.";

/** Whether "New project…" can make a repo named `name`. */
export function isRepoName(name: string): boolean {
  return REPO_NAME.test(name) && !/\.git$/i.test(name);
}
