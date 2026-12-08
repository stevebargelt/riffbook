// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the environment and the home folder. Jobs, speech, turn
// events, the issue tracker and the prototype runner are not built yet: each does nothing
// until the ticket that brings it.

import { homedir } from "node:os";
import * as path from "node:path";
import type { Clock, SessionAdapters } from "../engine/adapters";
import { APP_DATA_ENV, CHOOSE_FOLDER, FOLDER_CHOSEN } from "../shared/ports";
import { fileAppData } from "./app-data";
import { inspectFolder, scanRepos } from "./project-folders";

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

export function realAdapters(): SessionAdapters {
  const appDataDir = process.env[APP_DATA_ENV];
  if (!appDataDir) throw new Error(`The agent host needs ${APP_DATA_ENV}, set by the main process.`);
  const codeDir = path.join(homedir(), "code");
  return {
    clock: systemClock,
    projects: { scan: () => scanRepos(codeDir), inspect: inspectFolder, chooseFolder: folderDialog() },
    appData: fileAppData(appDataDir),
    turnEvents: { subscribe: () => () => {} },
    speech: { speak: () => {}, stop: () => {} },
    jobs: { sendTurn: () => {} },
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
