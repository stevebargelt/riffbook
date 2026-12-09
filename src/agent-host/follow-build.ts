// Following the build from the agent host: it runs the Session engine's `checkBuild` on a timer,
// often while the owner has a Session or the Project home open, seldom otherwise, and not at all
// once a check finds nothing left to follow. The Project home coming to show a Session as
// Building, or the open Session releasing a Ticket, checks at once and starts it again. Each
// notice a check finds goes to `notify`, for
// the main process to show as a macOS notification.

import type { Clock } from "../engine/adapters";
import type { BuildNotice, SessionEngine } from "../engine/session-engine";
import type { ViewModel } from "../engine/view-model";

/** Between checks while a Session or the Project home is open. */
export const OFTEN_MS = 60_000;
/** Between checks while neither is. */
export const SELDOM_MS = 15 * 60_000;

/**
 * Starts following the build at once. Returns a function that stops it: no further checks, and no
 * notices from one already running.
 */
export function followBuild({
  engine,
  clock,
  notify,
  log,
}: {
  engine: Pick<SessionEngine, "checkBuild" | "viewModel" | "onViewModel">;
  clock: Pick<Clock, "setTimeout">;
  notify: (notice: BuildNotice) => void;
  log: (message: string) => void;
}): () => void {
  let stopped = false;
  let checking = false;
  /** Woken while a check ran: that check may have read the world from before, so check again. */
  let again = false;
  let cancelTimer: (() => void) | undefined;

  const check = async () => {
    cancelTimer?.();
    cancelTimer = undefined;
    checking = true;
    let building = true;
    try {
      const found = await engine.checkBuild();
      building = found.building;
      if (!stopped) found.notices.forEach(notify);
    } catch (error) {
      // Not knowing is not done: keep following.
      log(`Riffbook could not check the build: ${String(error)}`);
    }
    checking = false;
    if (stopped) return;
    if (again) {
      again = false;
      void check();
    } else if (building) {
      cancelTimer = clock.setTimeout(() => void check(), watching(engine.viewModel()) ? OFTEN_MS : SELDOM_MS);
    }
  };

  const wake = () => {
    if (checking) again = true;
    else void check();
  };

  let before = engine.viewModel();
  const unsubscribe = engine.onViewModel((now) => {
    if (newlyBuilding(before, now) || newlyReleased(before, now)) wake();
    before = now;
  });
  wake();

  return () => {
    stopped = true;
    cancelTimer?.();
    unsubscribe();
  };
}

/** The owner is looking at a Session or the Project home. */
function watching({ screen }: ViewModel): boolean {
  return screen.kind === "session" || screen.kind === "project";
}

/**
 * The Project home shows a Session as Building that the last view model did not: the owner has
 * come to the home (from a Session they left, or from elsewhere), or a Session on it has become
 * Building since.
 */
function newlyBuilding(before: ViewModel, now: ViewModel): boolean {
  if (now.screen.kind !== "project") return false;
  const was = new Set(
    before.screen.kind === "project" && before.screen.project.path === now.screen.project.path
      ? before.screen.building.map((b) => b.id)
      : [],
  );
  return now.screen.building.some((b) => !was.has(b.id));
}

/** The open Session's Build tab shows a Ticket the last view model did not: it was just released. */
function newlyReleased(before: ViewModel, now: ViewModel): boolean {
  if (now.screen.kind !== "session") return false;
  const was = new Set(
    before.screen.kind === "session" && before.screen.session.id === now.screen.session.id
      ? before.screen.work.build.map((row) => row.number)
      : [],
  );
  return now.screen.work.build.some((row) => !was.has(row.number));
}
