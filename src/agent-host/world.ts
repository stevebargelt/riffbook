// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock. Jobs, speech, turn events, the issue tracker and the
// prototype runner are not built yet: each does nothing until the ticket that brings it.

import type { Clock, SessionAdapters } from "../engine/adapters";

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

export function realAdapters(): SessionAdapters {
  return {
    clock: systemClock,
    turnEvents: { subscribe: () => () => {} },
    speech: { speak: () => {}, stop: () => {} },
    jobs: { sendTurn: () => {} },
    issues: {
      createIssue: () => Promise.reject(new Error("The issue tracker is not connected yet.")),
    },
    prototypes: { start: () => {}, stop: () => {} },
  };
}
