// What the renderer draws, and all it ever receives: plain data, never raw agent events.
// Text is data too: the renderer sets it as text, never as HTML.

import type { ProjectRef, QuestionTag, SessionState, TranscriptEntry } from "./adapters";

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

/** One open question, as the Questions tab shows it. */
export interface QuestionView {
  id: string;
  spoken: string;
  tag: QuestionTag;
  recommended: string;
  longForm: string;
}

export type Screen =
  /** The Project picker, listing the apps in home's `AGENTS.md`: Riffbook opens here. */
  | { kind: "projects"; projects: ProjectRef[] }
  /** A Project's home: its Sessions, newest first. */
  | { kind: "project"; project: ProjectRef; sessions: SessionSummary[] }
  /**
   * "New project…": the owner names the repo, then confirms on screen. `confirm` is set once the
   * name is good, with where it will be cloned; `creating` while the repo is being made.
   */
  | {
      kind: "new-project";
      name: string;
      confirm: { path: string } | null;
      creating: boolean;
      /** Why the name was refused or creating failed; null when neither. */
      error: string | null;
    }
  /**
   * "Adopt repo…": a clone the owner picked, not yet in home's `AGENTS.md`. `remote` is its GitHub
   * repo, or null when it has none and Riffbook refuses it. Nothing is written or run before the
   * on-screen confirm; `adopting` while it runs, `adopted` once it has.
   */
  | {
      kind: "adopt";
      project: ProjectRef;
      remote: string | null;
      adopting: boolean;
      /** Why the repo was refused or adopting failed; null when neither. */
      error: string | null;
      adopted: {
        /** The installer's pull request; null when it opened none. */
        prUrl: string | null;
        /** What the installer printed. */
        output: string;
        /** What is left for the owner, which Riffbook cannot do. */
        checklist: string[];
      } | null;
    }
  /**
   * An open Session. `readOnly` when it is Done: its transcript can be read, not added to.
   */
  | {
      kind: "session";
      project: ProjectRef;
      session: SessionSummary & { readOnly: boolean };
      interview: {
        entries: InterviewEntry[];
        /** A message the owner must act on, such as signing in to Claude; null when none. */
        notice: string | null;
      };
      work: {
        questions: {
          /** Questions already put to the owner and not yet dropped, oldest first. */
          asked: QuestionView[];
          /** Questions waiting to be asked, in the order they will be asked. */
          queued: QuestionView[];
        };
        /** The Activity tab: the Interviewer's text output, as it streams. */
        activity: string;
      };
    };

export interface ViewModel {
  screen: Screen;
}
