// The GitHub issue tracker through `ghIssueTracker`, with a stand-in `gh` at the process boundary:
// what it asks `gh` to do, in which folder, and what it makes of `gh`'s answers.

import { describe, expect, it } from "vitest";
import { ghIssueTracker } from "./gh-issues";
import type { RunGh } from "./new-project";
import { promised } from "../shared/promised";

const REPO = "/Users/owner/code/plants";

/** A stand-in `gh`: records each call and answers with the next of `answers` (an Error rejects). */
function standInGh(answers: Array<string | Error>) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const gh: RunGh = (args, cwd) =>
    promised(() => {
      calls.push({ args, cwd });
      const answer = answers.shift() ?? "";
      if (answer instanceof Error) throw answer;
      return answer;
    });
  return { gh, calls };
}

describe("ghIssueTracker", () => {
  it("creates an issue in the Project's folder and reads its number from the URL gh prints", async () => {
    const { gh, calls } = standInGh(["https://github.com/owner/plants/issues/42\n"]);
    const made = await ghIssueTracker(gh).createIssue(REPO, {
      title: "Plant reminders",
      body: "## Problem\n\n--body is not a flag here",
      labels: ["spec", "ready-for-agent"],
    });
    expect(made).toEqual({ number: 42 });
    expect(calls).toEqual([
      {
        cwd: REPO,
        args: [
          "issue",
          "create",
          "--title",
          "Plant reminders",
          "--body",
          "## Problem\n\n--body is not a flag here",
          "--label",
          "spec",
          "--label",
          "ready-for-agent",
        ],
      },
    ]);
  });

  it("refuses an answer with no issue URL", async () => {
    const { gh } = standInGh(["Creating issue in owner/plants\n"]);
    await expect(ghIssueTracker(gh).createIssue(REPO, { title: "t", body: "b", labels: [] })).rejects.toThrow(
      /did not say its URL/,
    );
  });

  it("rewrites an issue's title and body, comments on it and adds labels", async () => {
    const { gh, calls } = standInGh([]);
    const tracker = ghIssueTracker(gh);
    await tracker.editIssue(REPO, 7, { title: "New title", body: "New body" });
    await tracker.comment(REPO, 7, "Updated from Session 2026-12-09.");
    await tracker.addLabels(REPO, 8, ["ready-for-agent"]);
    expect(calls).toEqual([
      { cwd: REPO, args: ["issue", "edit", "7", "--title", "New title", "--body", "New body"] },
      { cwd: REPO, args: ["issue", "comment", "7", "--body", "Updated from Session 2026-12-09."] },
      { cwd: REPO, args: ["issue", "edit", "8", "--add-label", "ready-for-agent"] },
    ]);
  });

  it("makes a native sub-issue by the child's id, read first, through the sub-issues API", async () => {
    const { gh, calls } = standInGh(["3141592\n", "{}"]);
    await ghIssueTracker(gh).addSubIssue(REPO, 7, 8);
    expect(calls).toEqual([
      { cwd: REPO, args: ["api", "repos/{owner}/{repo}/issues/8", "--jq", ".id"] },
      {
        cwd: REPO,
        args: [
          "api",
          "--method",
          "POST",
          "repos/{owner}/{repo}/issues/7/sub_issues",
          "-F",
          "sub_issue_id=3141592",
        ],
      },
    ]);
  });

  it("reads an issue, its labels and the pull requests that close it, each read by its URL", async () => {
    // As `gh` answered for a real closed issue, ids trimmed.
    const issue = {
      closedByPullRequestsReferences: [
        {
          id: "PR_1",
          number: 54,
          repository: { name: "plants" },
          url: "https://github.com/owner/plants/pull/54",
        },
        {
          id: "PR_2",
          number: 55,
          repository: { name: "plants" },
          url: "https://github.com/owner/plants/pull/55",
        },
      ],
      labels: [{ id: "LA_1", name: "ready-for-agent" }, { name: "needs-owner" }],
      state: "OPEN",
      stateReason: "",
      url: "https://github.com/owner/plants/issues/8",
    };
    const { gh, calls } = standInGh([
      JSON.stringify(issue),
      JSON.stringify({
        isDraft: true,
        number: 54,
        state: "OPEN",
        url: "https://github.com/owner/plants/pull/54",
      }),
      JSON.stringify({
        isDraft: false,
        number: 55,
        state: "MERGED",
        url: "https://github.com/owner/plants/pull/55",
      }),
    ]);

    expect(await ghIssueTracker(gh).readIssue(REPO, 8)).toEqual({
      url: "https://github.com/owner/plants/issues/8",
      closedAs: null,
      labels: ["ready-for-agent", "needs-owner"],
      pulls: [
        { number: 54, url: "https://github.com/owner/plants/pull/54", draft: true, state: "open" },
        { number: 55, url: "https://github.com/owner/plants/pull/55", draft: false, state: "merged" },
      ],
    });
    expect(calls).toEqual([
      {
        cwd: REPO,
        args: ["issue", "view", "8", "--json", "url,state,stateReason,labels,closedByPullRequestsReferences"],
      },
      {
        cwd: REPO,
        args: ["pr", "view", "https://github.com/owner/plants/pull/54", "--json", "number,url,isDraft,state"],
      },
      {
        cwd: REPO,
        args: ["pr", "view", "https://github.com/owner/plants/pull/55", "--json", "number,url,isDraft,state"],
      },
    ]);
  });

  it("reads why a closed issue was closed, and a closed pull request", async () => {
    const answer = (stateReason: string, prState = "CLOSED") => [
      JSON.stringify({
        closedByPullRequestsReferences: [{ number: 9, url: "https://github.com/owner/plants/pull/9" }],
        labels: [],
        state: "CLOSED",
        stateReason,
        url: "https://github.com/owner/plants/issues/8",
      }),
      JSON.stringify({
        isDraft: false,
        number: 9,
        state: prState,
        url: "https://github.com/owner/plants/pull/9",
      }),
    ];
    const read = async (stateReason: string) =>
      ghIssueTracker(standInGh(answer(stateReason)).gh).readIssue(REPO, 8);

    expect(await read("COMPLETED")).toMatchObject({
      closedAs: "completed",
      pulls: [{ state: "closed" }],
    });
    expect(await read("NOT_PLANNED")).toMatchObject({ closedAs: "not-planned" });
    // An issue closed as a duplicate was not built either.
    expect(await read("DUPLICATE")).toMatchObject({ closedAs: "not-planned" });
  });

  it("skips a closing pull request listed with no URL, rather than asking gh about it", async () => {
    const { gh, calls } = standInGh([
      JSON.stringify({
        closedByPullRequestsReferences: [{ number: 9 }],
        labels: [],
        state: "OPEN",
        url: "https://github.com/owner/plants/issues/8",
      }),
    ]);

    expect(await ghIssueTracker(gh).readIssue(REPO, 8)).toMatchObject({ pulls: [] });
    expect(calls).toHaveLength(1);
  });

  it("refuses an answer that is not an issue", async () => {
    const { gh } = standInGh(["Not Found\n"]);
    await expect(ghIssueTracker(gh).readIssue(REPO, 8)).rejects.toThrow(/did not say where issue #8 stands/);
  });

  it("closes an issue as completed", async () => {
    const { gh, calls } = standInGh([]);
    await ghIssueTracker(gh).closeIssue(REPO, 1);
    expect(calls).toEqual([{ cwd: REPO, args: ["issue", "close", "1", "--reason", "completed"] }]);
  });

  it("reads a branch's address on GitHub from gh browse, opening no browser", async () => {
    const { gh, calls } = standInGh(["https://github.com/owner/plants/tree/riffbook/s1\n"]);
    const url = await ghIssueTracker(gh).branchUrl(REPO, "riffbook/s1");
    expect(url).toBe("https://github.com/owner/plants/tree/riffbook/s1");
    expect(calls).toEqual([{ cwd: REPO, args: ["browse", "--no-browser", "--branch", "riffbook/s1"] }]);
  });

  it("refuses a gh browse answer that is not an address", async () => {
    const { gh } = standInGh(["Opening github.com/owner/plants in your browser.\n"]);
    await expect(ghIssueTracker(gh).branchUrl(REPO, "riffbook/s1")).rejects.toThrow(
      /did not say where branch riffbook\/s1 is/,
    );
  });

  it("lists the pull requests merged into main, the last 30, newest merge first (#37)", async () => {
    const { gh, calls } = standInGh([
      JSON.stringify([
        {
          number: 70,
          title: "feat: older",
          url: "https://github.com/owner/plants/pull/70",
          mergedAt: "2026-12-01T10:00:00Z",
        },
        {
          number: 69,
          title: "feat: newest",
          url: "https://github.com/owner/plants/pull/69",
          mergedAt: "2026-12-08T10:00:00Z",
        },
      ]),
    ]);
    const pulls = await ghIssueTracker(gh).mergedPulls(REPO);
    expect(pulls).toEqual([
      { number: 69, title: "feat: newest", url: "https://github.com/owner/plants/pull/69" },
      { number: 70, title: "feat: older", url: "https://github.com/owner/plants/pull/70" },
    ]);
    expect(calls).toEqual([
      {
        cwd: REPO,
        args: [
          "pr",
          "list",
          "--state",
          "merged",
          "--base",
          "main",
          "--search",
          "sort:updated-desc",
          "--limit",
          "100",
          "--json",
          "number,title,url,mergedAt",
        ],
      },
    ]);
  });

  it("keeps the 30 newest merges of those gh lists, however gh orders them (#37)", async () => {
    const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T10:00:00Z`;
    // A pull request opened long ago and merged last, listed after 30 that merged before it.
    const listed = [
      ...Array.from({ length: 30 }, (_, i) => ({
        number: 100 + i,
        title: `feat: ${i}`,
        url: `https://github.com/owner/plants/pull/${100 + i}`,
        mergedAt: day(i + 1),
      })),
      {
        number: 7,
        title: "feat: long-lived",
        url: "https://github.com/owner/plants/pull/7",
        mergedAt: "2026-12-01T10:00:00Z",
      },
    ];
    const { gh } = standInGh([JSON.stringify(listed)]);

    const pulls = await ghIssueTracker(gh).mergedPulls(REPO);

    expect(pulls).toHaveLength(30);
    expect(pulls[0]!.number).toBe(7);
    expect(pulls.map((p) => p.number)).not.toContain(100);
  });

  it("refuses a gh pr list answer that is not a list", async () => {
    const { gh } = standInGh(["no pull requests match your search\n"]);
    await expect(ghIssueTracker(gh).mergedPulls(REPO)).rejects.toThrow(
      /did not list the merged pull requests/,
    );
  });

  it("passes on why gh failed", async () => {
    const { gh } = standInGh([new Error("HTTP 404: Not Found")]);
    await expect(ghIssueTracker(gh).addSubIssue(REPO, 7, 8)).rejects.toThrow("HTTP 404: Not Found");
  });
});
