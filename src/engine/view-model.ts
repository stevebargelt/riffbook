// What the renderer draws, and all it ever receives: plain data, never raw agent events.
// Text is data too: the renderer sets it as text, never as HTML.

import type { ProjectRef, SessionState, TranscriptEntry } from "./adapters";

export type { ProjectRef, SessionState };

export type InterviewEntry = TranscriptEntry;

/** A Session as the Project home lists it. */
export interface SessionSummary {
  id: string;
  /** Its first turn, shortened, or "New Session" before there is one. */
  title: string;
  state: SessionState;
  /** Milliseconds since the epoch. */
  startedAt: number;
}

export type Screen =
  /** The Project picker: Riffbook opens here. */
  | { kind: "projects"; projects: ProjectRef[] }
  /** A Project's home: its Sessions, newest first. */
  | { kind: "project"; project: ProjectRef; sessions: SessionSummary[] }
  /**
   * An open Session. `readOnly` when it is Done: its transcript can be read, not added to.
   */
  | {
      kind: "session";
      project: ProjectRef;
      session: SessionSummary & { readOnly: boolean };
      interview: { entries: InterviewEntry[] };
    };

export interface ViewModel {
  screen: Screen;
}
