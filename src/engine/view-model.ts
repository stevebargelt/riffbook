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

/** The owner's voice settings, each applied live. */
export interface VoiceSettings {
  /** How long after Flux's `EndOfTurn` the turn ends, unless the owner goes on. */
  holdMs: number;
  /** Flux `eot_threshold`, 0.5 to 0.9. */
  eotThreshold: number;
  /** Project names and domain words, sent to Flux as `keyterm`s. */
  keyterms: string[];
}

export interface MicState {
  muted: boolean;
  /** Open: the mic listens all sitting. Hold-to-talk: only while the owner holds the key. */
  mode: "open" | "hold-to-talk";
  /** The owner is holding the talk key. */
  holding: boolean;
  /** Mic audio is going to speech-to-text now: the mic is on and a Session is open, not Done. */
  live: boolean;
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
      interview: {
        entries: InterviewEntry[];
        /** The words of the turn the owner is speaking now, before it ends; "" when none. */
        live: string;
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
  /** The voice front, the same on every screen. */
  voice: {
    settings: VoiceSettings;
    mic: MicState;
    /** Whether a Deepgram key is stored. The key itself never leaves the agent host. */
    hasDeepgramKey: boolean;
  };
}
