// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the environment and the owner's files. Speech, turn
// events, the issue tracker and the prototype runner are not built yet: each does nothing
// until the ticket that brings it.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type { Clock, SessionAdapters } from "../engine/adapters";
import { sdkJobs } from "./sdk-jobs";

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

/** An app opened from the Finder gets a bare PATH; the owner's login shell has the real one. */
function loginShellPath(): string | undefined {
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const found = execFileSync(shell, ["-lc", 'printf %s "$PATH"'], { encoding: "utf8", timeout: 5_000 });
    return found.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The owner's home folder: `HOME` when set, else what the OS says. */
function home(): string {
  return process.env.HOME || homedir();
}

function installedPlugins(): string | null {
  try {
    return readFileSync(path.join(home(), ".claude", "plugins", "installed_plugins.json"), "utf8");
  } catch {
    return null;
  }
}

export function realAdapters(): SessionAdapters {
  return {
    clock: systemClock,
    turnEvents: { subscribe: () => () => {} },
    speech: { speak: () => {}, stop: () => {} },
    // No Project picker yet: Jobs run in the owner's home folder, with read-only tools.
    jobs: sdkJobs({ env: process.env, loginShellPath, installedPlugins, cwd: home() }),
    issues: {
      createIssue: () => Promise.reject(new Error("The issue tracker is not connected yet.")),
    },
    prototypes: { start: () => {}, stop: () => {} },
  };
}
