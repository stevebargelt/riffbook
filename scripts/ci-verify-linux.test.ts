// CI's verify-linux job (#118): read from the CI workflow, it runs scripts/runner-verify.sh and
// uploads the evidence folder riff.mjs writes, so a run's log shows the Doctor and the journey
// and its artifact holds their screenshots. It reads the staged copy under
// .github/staged-workflows/ while one waits there to be installed, and the installed one otherwise.

import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const staged = path.join(root, ".github", "staged-workflows", "ci.yml");
const workflow = existsSync(staged) ? staged : path.join(root, ".github", "workflows", "ci.yml");

/** The text of the `verify-linux` job, up to the next job. */
function verifyLinuxJob(): string {
  const yml = readFileSync(workflow, "utf8");
  const start = yml.indexOf("\n  verify-linux:");
  if (start < 0) throw new Error(`no verify-linux job in ${workflow}`);
  const next = /\n {2}[\w-]+:\n/g;
  next.lastIndex = start + 1;
  const end = next.exec(yml)?.index ?? yml.length;
  return yml.slice(start, end);
}

describe("CI's verify-linux job", () => {
  it("runs on Linux with a time limit", () => {
    expect(verifyLinuxJob()).toContain("runs-on: ubuntu-latest");
    expect(verifyLinuxJob()).toMatch(/timeout-minutes: \d+/);
  });

  it("installs, then runs scripts/runner-verify.sh, which runs the Doctor and the journey", () => {
    const job = verifyLinuxJob();
    expect(job.indexOf("pnpm install --frozen-lockfile")).toBeGreaterThan(-1);
    expect(job.indexOf("run: scripts/runner-verify.sh")).toBeGreaterThan(
      job.indexOf("pnpm install --frozen-lockfile"),
    );
    const script = readFileSync(path.join(root, "scripts", "runner-verify.sh"), "utf8");
    for (const command of [
      "scripts/runner-verify-setup.sh",
      '"$R" launch',
      '"$R" doctor',
      "\"$R\" click '#new-session'",
    ])
      expect(script).toContain(command);
  });

  it("uploads riff.mjs's evidence folder even when a step fails", () => {
    const job = verifyLinuxJob();
    const upload = job.slice(job.indexOf("uses: actions/upload-artifact"));
    expect(job).toMatch(/if: always\(\)\n\s+uses: actions\/upload-artifact/);
    const riff = readFileSync(path.join(root, ".claude", "skills", "verify-riffbook", "riff.mjs"), "utf8");
    expect(riff).toContain('path.join(homedir(), ".cache", "riffbook-verify")');
    expect(riff).toContain('path.join(dir, "evidence")');
    expect(upload).toContain("path: ~/.cache/riffbook-verify/*/evidence/");
  });
});
