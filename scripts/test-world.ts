// Vitest's global setup: every test runs as on the owner's Mac, wherever it runs. The temp folder
// is reached through a symlink (macOS's `/var` → `/private/var`), so a test that compares the
// path it made with one a child process reports fails here too, and it is as long as macOS's
// `/var/folders/…/T`, so a test that expects a path in it to stay short fails here too; and HOME is a folder whose
// `~/.config/riffbook/.env` sets every voice key, so a test that reads the real home finds keys
// it did not give (#66). The test workers inherit both.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

/** A macOS TMPDIR, resolved: the owner's is this long. */
const MAC_TMPDIR = "/private/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T";

export default function setup(): () => void {
  const system = realpathSync(tmpdir());
  const world = mkdtempSync(path.join(system, "riffbook-test-world-"));
  // The temp folder sits as deep as on the Mac, so a path made in it (a socket's, at most 104
  // bytes on macOS) is as long here as there (#108).
  const deeper = Math.max(1, MAC_TMPDIR.length - system.length - 1);
  const mac = path.join(world, "as-long-as-macos".padEnd(deeper, "-").slice(0, deeper));
  const temp = path.join(mac, "private-tmp");
  mkdirSync(temp, { recursive: true });
  symlinkSync(temp, path.join(mac, "tmp"));
  const home = path.join(world, "home");
  mkdirSync(path.join(home, ".config", "riffbook"), { recursive: true });
  writeFileSync(
    path.join(home, ".config", "riffbook", ".env"),
    "DEEPGRAM_API_KEY=dg-owner-home\nAZURE_SPEECH_KEY=az-owner-home\nAZURE_SPEECH_REGION=westus2\n",
  );

  const was = { TMPDIR: process.env.TMPDIR, HOME: process.env.HOME };
  process.env.TMPDIR = path.join(mac, "tmp");
  process.env.HOME = home;
  return () => {
    for (const [name, value] of Object.entries(was))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    rmSync(world, { recursive: true, force: true });
  };
}
