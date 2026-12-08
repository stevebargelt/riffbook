// What the renderer draws, and all it ever receives: plain data, never raw agent events.
// Text is data too: the renderer sets it as text, never as HTML.

export interface InterviewEntry {
  id: string;
  speaker: "owner" | "agent";
  text: string;
  /** Milliseconds since the epoch, from the engine's clock. */
  at: number;
}

export interface ViewModel {
  interview: { entries: InterviewEntry[] };
}
