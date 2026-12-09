// The GitHub issue tracker through `ghIssueTracker`, with a stand-in `gh` at the process boundary:
// what it asks `gh` to do, in which folder, and what it makes of `gh`'s answers.

import { describe, expect, it } from "vitest";
import { ghIssueTracker } from "./gh-issues";
import type { RunGh } from "./new-project";

const REPO = "/Users/owner/code/plants";

/** A stand-in `gh`: records each call and answers with the next of `answers` (an Error rejects). */
function standInGh(answers: Array<string | Error>) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const gh: RunGh = async (args, cwd) => {
    calls.push({ args, cwd });
    const answer = answers.shift() ?? "";
    if (answer instanceof Error) throw answer;
    return answer;
  };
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

  it("passes on why gh failed", async () => {
    const { gh } = standInGh([new Error("HTTP 404: Not Found")]);
    await expect(ghIssueTracker(gh).addSubIssue(REPO, 7, 8)).rejects.toThrow("HTTP 404: Not Found");
  });
});
