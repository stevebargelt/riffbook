// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the console, the environment, the network and the
// owner's files. Speech, the issue tracker and the prototype runner are not built yet:
// each does nothing until the ticket that brings it.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type { Clock, Keys, SessionAdapters } from "../engine/adapters";
import { USER_DATA_ARG } from "../shared/ports";
import { fluxTurnEvents } from "./flux";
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

/** The owner's keys, in a file only they can read, in Riffbook's app data (never the repo). */
function fileKeys(file: string): Keys & { deepgramKey(): string | undefined } {
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  };
  return {
    deepgramKey: () => read().deepgram || undefined,
    hasDeepgramKey: () => Boolean(read().deepgram),
    setDeepgramKey(key) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...read(), deepgram: key }), { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

/** `userDataDir` is Electron's app data folder, which the main process passes in. */
export function realAdapters(userDataDir: string): SessionAdapters {
  const storedKeys = fileKeys(path.join(userDataDir, "keys.json"));
  const turnEvents = fluxTurnEvents({
    openSocket(url, protocols, on) {
      const socket = new WebSocket(url, protocols);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => on.open();
      socket.onmessage = (event) => on.message(event.data);
      socket.onclose = () => on.close();
      socket.onerror = () => on.error();
      return socket;
    },
    deepgramKey: storedKeys.deepgramKey,
    log: (message) => console.error(message),
  });
  const keys: Keys = {
    hasDeepgramKey: storedKeys.hasDeepgramKey,
    setDeepgramKey(key) {
      storedKeys.setDeepgramKey(key);
      turnEvents.keyChanged();
    },
  };
  return {
    clock: systemClock,
    turnEvents,
    keys,
    speech: { speak: () => {}, stop: () => {} },
    // No Project picker yet: Jobs run in the owner's home folder, with read-only tools.
    jobs: sdkJobs({ env: process.env, loginShellPath, installedPlugins, cwd: home() }),
    issues: {
      createIssue: () => Promise.reject(new Error("The issue tracker is not connected yet.")),
    },
    prototypes: { start: () => {}, stop: () => {} },
  };
}

/** The app data folder the main process named on the agent host's command line. */
export function userDataDirFromArgs(): string {
  const index = process.argv.indexOf(USER_DATA_ARG);
  const dir = index >= 0 ? process.argv[index + 1] : undefined;
  if (!dir) throw new Error(`The agent host needs ${USER_DATA_ARG} <dir> from the main process.`);
  return dir;
}
