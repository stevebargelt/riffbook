// The issue tracker for real: GitHub issues in a Project's repo, through the owner's `gh`, run in
// the Project's folder so that `gh` finds the repo from its git remote.

import { MERGED_PULLS, type IssueTracker, type MergedPull } from "../engine/adapters";
import type { RunGh } from "./new-project";

/**
 * Issues with `gh issue create`, `gh issue edit`, `gh issue comment`, `gh issue close` and
 * `gh issue view` (with `gh pr view` for each pull request that closes it), a branch's address with
 * `gh browse --no-browser --branch`, the pull requests merged into `main` with `gh pr list`; a native sub-issue with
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
    async readIssue(repo, number) {
      const out = await gh(
        [
          "issue",
          "view",
          String(number),
          "--json",
          "url,state,stateReason,labels,closedByPullRequestsReferences",
        ],
        repo,
      );
      const issue = parse(out) as GhIssue | undefined;
      if (typeof issue?.url !== "string" || typeof issue.state !== "string")
        throw new Error(
          `gh did not say where issue #${number} stands (it said ${JSON.stringify(out.trim())})`,
        );
      // Each pull request by its URL, which `gh` reads whichever repo it is in.
      const pulls = await Promise.all(
        (issue.closedByPullRequestsReferences ?? [])
          .flatMap((ref) => (typeof ref?.url === "string" ? [ref.url] : []))
          .map(async (url) => {
            const pr = parse(await gh(["pr", "view", url, "--json", "number,url,isDraft,state"], repo)) as
              GhPull | undefined;
            if (typeof pr?.url !== "string") throw new Error(`gh did not say where ${url} stands`);
            const state = pr.state === "MERGED" ? "merged" : pr.state === "OPEN" ? "open" : "closed";
            return { number: pr.number, url: pr.url, draft: pr.isDraft === true, state } as const;
          }),
      );
      return {
        url: issue.url,
        // GitHub closes an issue as completed, or else as not planned or a duplicate: not built.
        closedAs:
          issue.state !== "CLOSED" ? null : issue.stateReason === "COMPLETED" ? "completed" : "not-planned",
        labels: (issue.labels ?? []).map((label) => label.name),
        pulls,
      };
    },
    async closeIssue(repo, number) {
      await gh(["issue", "close", String(number), "--reason", "completed"], repo);
    },
    async branchUrl(repo, branch) {
      const url = (await gh(["browse", "--no-browser", "--branch", branch], repo)).trim();
      if (!/^https:\/\/\S+$/.test(url))
        throw new Error(`gh did not say where branch ${branch} is (it said ${JSON.stringify(url)})`);
      return url;
    },
    async mergedPulls(repo) {
      const out = await gh(
        [
          "pr",
          "list",
          "--state",
          "merged",
          "--base",
          "main",
          // gh lists by when a pull request was opened, so a long-open one merged today would fall
          // past the last 30; a merge updates it, so the newest merges are among those updated last.
          "--search",
          "sort:updated-desc",
          "--limit",
          String(MERGED_PULLS_READ),
          "--json",
          "number,title,url,mergedAt",
        ],
        repo,
      );
      const pulls = parse(out);
      if (!Array.isArray(pulls))
        throw new Error(`gh did not list the merged pull requests (it said ${JSON.stringify(out.trim())})`);
      // Newest merge first, whatever order gh lists them in.
      return (pulls as GhMergedPull[])
        .filter((p) => typeof p?.number === "number" && typeof p.url === "string")
        .sort((a, b) => String(b.mergedAt ?? "").localeCompare(String(a.mergedAt ?? "")))
        .slice(0, MERGED_PULLS)
        .map((p): MergedPull => ({ number: p.number, title: String(p.title ?? ""), url: p.url }));
    },
  };
}

/** What `gh issue view --json` and `gh pr view --json` print, as far as Riffbook reads it. */
interface GhIssue {
  url: string;
  state: string;
  stateReason?: string;
  labels?: Array<{ name: string }>;
  closedByPullRequestsReferences?: Array<{ url?: string }>;
}
interface GhPull {
  number: number;
  url: string;
  isDraft?: boolean;
  state: string;
}

/** How many recently updated merged pull requests are read to find the newest `MERGED_PULLS` merges. */
const MERGED_PULLS_READ = 100;

interface GhMergedPull {
  number: number;
  title?: string;
  url: string;
  mergedAt?: string;
}

function parse(out: string): unknown {
  try {
    return JSON.parse(out);
  } catch {
    return undefined;
  }
}
