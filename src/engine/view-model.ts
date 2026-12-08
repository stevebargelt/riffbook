// What the renderer draws, and all it ever receives: plain data, never raw agent events.
// Text is data too: the renderer sets it as text, never as HTML.

import type { QuestionTag } from "./adapters";

export interface InterviewEntry {
  id: string;
  speaker: "owner" | "agent";
  text: string;
  /** Milliseconds since the epoch, from the engine's clock. */
  at: number;
}

/** One open question, as the Questions tab shows it. */
export interface QuestionView {
  id: string;
  spoken: string;
  tag: QuestionTag;
  recommended: string;
  longForm: string;
}

export interface ViewModel {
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
}
