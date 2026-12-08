// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the environment and the owner's files. Speech, turn
// events, the issue tracker and the prototype runner are not built yet: each does nothing
// until the ticket that brings it.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import * as path from "node:path";
import type { Clock, SessionAdapters } from "../engine/adapters";
import { claudeExecutableOutsideAsar, pathFromShellOutput, PRINT_PATH } from "./job-setup";
import { sdkJobs } from "./sdk-jobs";

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * An app opened from the Finder gets a bare PATH; the owner's shell has the real one. It is
 * read from an interactive login shell, so a PATH set in `.zshrc` (nvm, say) counts too.
 */
function loginShellPath(): string | undefined {
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const output = execFileSync(shell, ["-ilc", PRINT_PATH], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return pathFromShellOutput(output);
  } catch {
    return undefined;
  }
}

/**
 * The `claude` binary to run when the app is packaged: the Agent SDK would find it inside
 * `app.asar`, where it cannot be run. Undefined when not packaged, or if it cannot be found:
 * the SDK then finds its own, or says it cannot.
 */
function claudeExecutable(): string | undefined {
  try {
    const sdk = createRequire(__filename).resolve("@anthropic-ai/claude-agent-sdk");
    const binary = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`;
    return claudeExecutableOutsideAsar(createRequire(sdk).resolve(binary));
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
    jobs: sdkJobs({
      env: process.env,
      loginShellPath,
      installedPlugins,
      claudeExecutable: claudeExecutable(),
      cwd: home(),
    }),
    issues: {
      createIssue: () => Promise.reject(new Error("The issue tracker is not connected yet.")),
    },
    prototypes: { start: () => {}, stop: () => {} },
  };
}
