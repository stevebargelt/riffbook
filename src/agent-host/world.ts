// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the console, the network and the disk. Speech, Jobs,
// the issue tracker and the prototype runner are not built yet: each does nothing until
// the ticket that brings it.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { Clock, Keys, SessionAdapters } from "../engine/adapters";
import { USER_DATA_ARG } from "../shared/ports";
import { fluxTurnEvents } from "./flux";

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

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
    jobs: { sendTurn: () => {}, sendLiveWords: () => {} },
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
