import type { SessionAdapters } from "./adapters";
import type { InterviewEntry, ViewModel } from "./view-model";

/**
 * The Session engine: every rule of a Session, behind this interface. The agent host
 * drives it with what the owner does and renders what it reports through `onViewModel`.
 */
export interface SessionEngine {
  /** The owner typed a turn and sent it. Blank turns are ignored. */
  typedTurn(text: string): void;
  /** A copy of what the panes should show now. */
  viewModel(): ViewModel;
  /** Calls `listener` with the new view model after each change, until unsubscribed. */
  onViewModel(listener: (viewModel: ViewModel) => void): () => void;
}

export function createSessionEngine(adapters: SessionAdapters): SessionEngine {
  const { clock, jobs } = adapters;
  const entries: InterviewEntry[] = [];
  const listeners = new Set<(viewModel: ViewModel) => void>();

  const viewModel = (): ViewModel => ({
    interview: { entries: entries.map((entry) => ({ ...entry })) },
  });

  const changed = () => {
    for (const listener of listeners) listener(viewModel());
  };

  return {
    typedTurn(text) {
      const turn = text.trim();
      if (turn === "") return;
      entries.push({ id: `turn-${entries.length + 1}`, speaker: "owner", text: turn, at: clock.now() });
      jobs.sendTurn(turn);
      changed();
    },
    viewModel,
    onViewModel(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
