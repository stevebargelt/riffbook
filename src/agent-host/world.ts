// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the console, the environment, the network and the
// owner's files. Speech, the issue tracker and the prototype runner are not built yet:
// each does nothing until the ticket that brings it.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type { Clock, Keys, SessionAdapters } from "../engine/adapters";
import { APP_DATA_ENV, CHOOSE_FOLDER, FOLDER_CHOSEN } from "../shared/ports";
import { fileAppData } from "./app-data";
import { fluxTurnEvents } from "./flux";
import { inspectFolder, scanRepos } from "./project-folders";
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

/** App data lives in Electron's userData folder, which the main process names in `RIFFBOOK_APP_DATA`. */
export function realAdapters(): SessionAdapters {
  const appDataDir = process.env[APP_DATA_ENV];
  if (!appDataDir) throw new Error(`The agent host needs ${APP_DATA_ENV}, set by the main process.`);
  const codeDir = path.join(home(), "code");
  const storedKeys = fileKeys(path.join(appDataDir, "keys.json"));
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
    projects: { scan: () => scanRepos(codeDir), inspect: inspectFolder, chooseFolder: folderDialog() },
    appData: fileAppData(appDataDir),
    turnEvents,
    keys,
    speech: { speak: () => {}, stop: () => {} },
    // Jobs still run in the owner's home folder, with read-only tools, not in the Session's Project.
    jobs: sdkJobs({ env: process.env, loginShellPath, installedPlugins, cwd: home() }),
    issues: {
      createIssue: () => Promise.reject(new Error("The issue tracker is not connected yet.")),
    },
    prototypes: { start: () => {}, stop: () => {} },
  };
}

/** Asks the main process to show the folder dialog, and waits for its answer. */
function folderDialog(): () => Promise<string | undefined> {
  const waiting = new Map<number, (path: string | undefined) => void>();
  let nextId = 0;
  process.parentPort.on("message", (event: { data: unknown }) => {
    const answer = event.data as { type?: unknown; id?: unknown; path?: unknown } | null;
    if (answer?.type !== FOLDER_CHOSEN || typeof answer.id !== "number") return;
    const resolve = waiting.get(answer.id);
    waiting.delete(answer.id);
    resolve?.(typeof answer.path === "string" ? answer.path : undefined);
  });
  return () =>
    new Promise((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve);
      process.parentPort.postMessage({ type: CHOOSE_FOLDER, id });
    });
}
