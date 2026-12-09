// The world every test runs in (scripts/test-world.ts): if it went, the tests would again pass
// on Linux and fail on the owner's Mac.

import { readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

describe("the tests' world", () => {
  it("reaches the temp folder through a symlink, as macOS does", () => {
    expect(realpathSync(tmpdir())).not.toBe(tmpdir());
  });

  it("has a home whose ~/.config/riffbook/.env sets every voice key", () => {
    expect(homedir()).toContain("riffbook-test-world-");
    const env = readFileSync(path.join(homedir(), ".config", "riffbook", ".env"), "utf8");
    for (const key of ["DEEPGRAM_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"])
      expect(env).toMatch(new RegExp(`^${key}=.+$`, "m"));
  });
});
