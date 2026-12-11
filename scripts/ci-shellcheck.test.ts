// CI's lint of the shell scripts (#120): the `check` job's shellcheck step, read from the CI
// workflow and run as GitHub runs a step (`bash -eo pipefail`) against a temporary repository.
// It reads the staged copy under .github/staged-workflows/ while one waits there to be
// installed, and the installed one otherwise.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const staged = path.join(root, ".github", "staged-workflows", "ci.yml");
const workflow = existsSync(staged) ? staged : path.join(root, ".github", "workflows", "ci.yml");

/** The `run:` command of the `check` job's shellcheck step. */
function shellcheckStep(): string {
  const yml = readFileSync(workflow, "utf8");
  const check = yml.slice(yml.indexOf("\n  check:"), yml.indexOf("\n  sandbox-macos:"));
  const step = /- name: Lint the shell scripts \(shellcheck\)\n\s+run: (.+)\n/.exec(check);
  if (!step?.[1]) throw new Error(`no shellcheck step in the check job of ${workflow}`);
  return step[1];
}

const hasShellcheck = spawnSync("shellcheck", ["--version"]).status === 0;

/** Runs the step in a new git repository that tracks `scripts` (name → contents). */
function runStep(scripts: Record<string, string>): number | null {
  const repo = mkdtempSync(path.join(tmpdir(), "riffbook-shellcheck-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  for (const [name, text] of Object.entries(scripts)) writeFileSync(path.join(repo, name), text);
  if (Object.keys(scripts).length > 0) execFileSync("git", ["add", "."], { cwd: repo });
  return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shellcheckStep()], {
    cwd: repo,
  }).status;
}

describe("CI's shellcheck step", () => {
  it("lints every tracked *.sh at warning severity", () => {
    expect(shellcheckStep()).toContain("git ls-files -z '*.sh'");
    expect(shellcheckStep()).toContain("shellcheck --severity=warning");
  });

  // ubuntu-latest, where CI's check job runs, has shellcheck; a Mac without it skips these.
  it.skipIf(!hasShellcheck)("fails on a tracked script with a shellcheck warning", () => {
    expect(runStep({ "ok.sh": '#!/bin/sh\necho "$1"\n', "bad.sh": "#!/bin/sh\nrm -rf $1/*\n" })).not.toBe(0);
  });

  it.skipIf(!hasShellcheck)("passes a script with only info-level findings, and no scripts at all", () => {
    expect(runStep({ "info.sh": "#!/bin/sh\necho 'run `pnpm check`'\n" })).toBe(0);
    expect(runStep({})).toBe(0);
  });
});
