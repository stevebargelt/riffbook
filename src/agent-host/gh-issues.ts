// The issue tracker for real: GitHub issues in a Project's repo, through the owner's `gh`, run in
// the Project's folder so that `gh` finds the repo from its git remote.

import type { IssueTracker } from "../engine/adapters";
import type { RunGh } from "./new-project";

/**
 * Issues with `gh issue create`, `gh issue edit` and `gh issue comment`; a native sub-issue with
 * GitHub's sub-issues REST API (`gh api`), which takes the child's id, not its number. `{owner}`
 * and `{repo}` in a `gh api` path are filled in by `gh` from the folder's repo.
 */
export function ghIssueTracker(gh: RunGh): IssueTracker {
  return {
    async createIssue(repo, { title, body, labels }) {
      const out = await gh(
        ["issue", "create", "--title", title, "--body", body, ...labels.flatMap((l) => ["--label", l])],
        repo,
      );
      const number = out.match(/\/issues\/(\d+)\s*$/)?.[1];
      if (!number)
        throw new Error(`gh made an issue but did not say its URL (it said ${JSON.stringify(out.trim())})`);
      return { number: Number(number) };
    },
    async editIssue(repo, number, { title, body }) {
      await gh(["issue", "edit", String(number), "--title", title, "--body", body], repo);
    },
    async comment(repo, number, body) {
      await gh(["issue", "comment", String(number), "--body", body], repo);
    },
    async addSubIssue(repo, parent, child) {
      const id = (await gh(["api", `repos/{owner}/{repo}/issues/${child}`, "--jq", ".id"], repo)).trim();
      if (!/^\d+$/.test(id))
        throw new Error(`gh did not say issue #${child}'s id (it said ${JSON.stringify(id)})`);
      await gh(
        [
          "api",
          "--method",
          "POST",
          `repos/{owner}/{repo}/issues/${parent}/sub_issues`,
          "-F",
          `sub_issue_id=${id}`,
        ],
        repo,
      );
    },
    async addLabels(repo, number, labels) {
      await gh(["issue", "edit", String(number), "--add-label", labels.join(",")], repo);
    },
  };
}
