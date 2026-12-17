// CI's bars-hold-still job (#132): read from the CI workflow, it runs scripts/ci-verify-bars.sh on
// macOS (where the system font sets each button's width) and on Linux, and that script opens a
// Session in Riffbook and runs scripts/verify-bars-hold-still.sh, failing when it fails. It reads
// the staged copy under .github/staged-workflows/ while one waits there to be installed, and the
// installed one otherwise.

import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const staged = path.join(root, ".github", "staged-workflows", "ci.yml");
const workflow = existsSync(staged) ? staged : path.join(root, ".github", "workflows", "ci.yml");

/** The text of the `bars-hold-still` job, up to the next job. */
function barsJob(): string {
  const yml = readFileSync(workflow, "utf8");
  const start = yml.indexOf("\n  bars-hold-still:");
  if (start < 0) throw new Error(`no bars-hold-still job in ${workflow}`);
  const next = /\n {2}[\w-]+:\n/g;
  next.lastIndex = start + 1;
  const end = next.exec(yml)?.index ?? yml.length;
  return yml.slice(start, end);
}

const script = (): string => readFileSync(path.join(root, "scripts", "ci-verify-bars.sh"), "utf8");

describe("CI's bars-hold-still job", () => {
  it("runs on macOS and Linux, each to the end, with a time limit", () => {
    const job = barsJob();
    expect(job).toMatch(/os: \[macos-latest, ubuntu-latest\]/);
    expect(job).toContain("runs-on: ${{ matrix.os }}");
    expect(job).toContain("fail-fast: false");
    expect(job).toMatch(/timeout-minutes: \d+/);
  });

  it("installs, then runs scripts/ci-verify-bars.sh", () => {
    const job = barsJob();
    const install = job.indexOf("pnpm install --frozen-lockfile");
    expect(install).toBeGreaterThan(-1);
    expect(job.indexOf("run: scripts/ci-verify-bars.sh")).toBeGreaterThan(install);
  });

  it("readies the runner, opens a Session in Riffbook and fails when the bars check fails", () => {
    const text = script();
    const order = [
      "scripts/runner-verify-setup.sh",
      '"$R" launch',
      "\"$R\" click '#project-list button' --text Riffbook",
      "\"$R\" click '#new-session'",
      "\"$R\" wait '#session-screen'",
      "scripts/verify-bars-hold-still.sh || status=$?",
      'exit "$status"',
    ].map((command) => text.indexOf(command));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toContain("set -euo pipefail");
    const bars = readFileSync(path.join(root, "scripts", "verify-bars-hold-still.sh"), "utf8");
    expect(bars).toMatch(/exit 1/);
  });

  it("uploads riff.mjs's evidence folder per OS even when a step fails", () => {
    const job = barsJob();
    const upload = job.slice(job.indexOf("uses: actions/upload-artifact"));
    expect(job).toMatch(/if: always\(\)\n\s+uses: actions\/upload-artifact/);
    expect(upload).toContain("name: bars-hold-still-${{ matrix.os }}");
    expect(upload).toContain("path: ~/.cache/riffbook-verify/*/evidence/");
  });
});
