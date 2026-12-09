// Vitest's global setup: every test runs as on the owner's Mac, wherever it runs. The temp folder
// is reached through a symlink (macOS's `/var` → `/private/var`), so a test that compares the
// path it made with one a child process reports fails here too; and HOME is a folder whose
// `~/.config/riffbook/.env` sets every voice key, so a test that reads the real home finds keys
// it did not give (#66). The test workers inherit both.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

export default function setup(): () => void {
  const world = mkdtempSync(path.join(realpathSync(tmpdir()), "riffbook-test-world-"));
  const temp = path.join(world, "private-tmp");
  mkdirSync(temp);
  symlinkSync(temp, path.join(world, "tmp"));
  const home = path.join(world, "home");
  mkdirSync(path.join(home, ".config", "riffbook"), { recursive: true });
  writeFileSync(
    path.join(home, ".config", "riffbook", ".env"),
    "DEEPGRAM_API_KEY=dg-owner-home\nAZURE_SPEECH_KEY=az-owner-home\nAZURE_SPEECH_REGION=westus2\n",
  );

  const was = { TMPDIR: process.env.TMPDIR, HOME: process.env.HOME };
  process.env.TMPDIR = path.join(world, "tmp");
  process.env.HOME = home;
  return () => {
    for (const [name, value] of Object.entries(was))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    rmSync(world, { recursive: true, force: true });
  };
}
