// What the renderer draws, and all it ever receives: plain data, never raw agent events.
// Text is data too: the renderer sets it as text, never as HTML.

import type {
  BuildState,
  Decision,
  FiledSpec,
  FiledTicket,
  Picked,
  ProjectRef,
  QuestionTag,
  SessionState,
  TranscriptEntry,
} from "./adapters";

export type { Picked, ProjectRef, SessionState };

/** One section of the Spec, under its heading (the Spec's title for what comes before the first). */
export interface SpecSection {
  heading: string;
  text: string;
}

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

/** One Job as the Activity tab shows it. */
export interface JobView {
  id: string;
  role: "interviewer" | "background" | "conductor";
  /** The Skill it runs; the Conductor runs none. */
  skill: string | null;
  purpose: string;
  status: "running" | "finished" | "stopped" | "failed";
  /** What happened to it, oldest first: started, changed course, finished, stopped. */
  events: string[];
  /** Its text output, as it streams. */
  text: string;
}

/** An override or pin the owner made, as the Decisions tab shows it. */
export type DecisionView = Decision;

/**
 * Something a Job wants to send off the Mac, waiting on the owner's on-screen confirm: creating the
 * Spec issue, or filing a Ticket under it and releasing it to the agent runner. Never by voice.
 */
export interface ConfirmView {
  id: string;
  kind: "spec" | "ticket";
  title: string;
  body: string;
  /**
   * The purpose of the running prototype Job whose area a Ticket is in: confirmed while that Job
   * runs, it is filed held, without `ready-for-agent`. Null for a Spec, a Ticket in no prototype's
   * area, and once that Job has stopped.
   */
  prototype: string | null;
}

export type Screen =
  /** The Project picker, listing the apps in home's `AGENTS.md`: Riffbook opens here. */
  | { kind: "projects"; projects: ProjectRef[] }
  /**
   * A Project's home: its Sessions, newest first, and "Building now": each of them that is
   * Building, newest first, with its Build rows as the Build tab shows them.
   */
  | {
      kind: "project";
      project: ProjectRef;
      sessions: SessionSummary[];
      building: Array<{ id: string; title: string; rows: BuildRow[] }>;
    }
  /**
   * "New project…": the owner names the repo and says what it is, then confirms on screen.
   * `confirm` is set once both are good, with where it will be cloned and what it is; `creating`
   * while the repo is being made.
   */
  | {
      kind: "new-project";
      name: string;
      /** What it is, in a few words on one line: its GitHub description and in its pointer line. */
      whatItIs: string;
      confirm: { path: string; whatItIs: string } | null;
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
        /** The words of the turn the owner is speaking now, before it ends; "" when none. */
        live: string;
        /** A message the owner must act on, such as signing in to Claude; null when none. */
        notice: string | null;
        /**
         * Pick mode: `picking` while a click on the prototype, a Spec section or a Ticket picks it;
         * `chip`, what was picked, goes with the owner's next turn; null when nothing is.
         */
        pointing: { picking: boolean; chip: Picked | null };
      };
      work: {
        questions: {
          /** Questions already put to the owner and not yet dropped, oldest first. */
          asked: QuestionView[];
          /** Questions waiting to be asked, in the order they will be asked. */
          queued: QuestionView[];
        };
        /** The Activity tab: every Job of the Session, oldest first. */
        activity: JobView[];
        /** The Decisions tab, oldest first. */
        decisions: DecisionView[];
        /** The Skill the Interviewer runs, and whether the owner pinned it; null before the first turn. */
        interviewer: { skill: string; pinned: boolean } | null;
        /** The Spec tab, read-only: the Session's Spec issue as filed, or null before it is. */
        spec: FiledSpec | null;
        /** The Spec's body in sections, each of which pick mode can pick; empty before it is filed. */
        specSections: SpecSection[];
        /**
         * The Tickets filed under the Spec, oldest first. `held` names the purpose of the running
         * prototype a held Ticket waits on; null on any other.
         */
        tickets: Array<Pick<FiledTicket, "number" | "title"> & { held: string | null }>;
        /** What waits on the owner's on-screen confirm, oldest first. */
        confirms: ConfirmView[];
        /** The Build tab, read-only: one row per Ticket released to the agent runner, oldest first. */
        build: BuildRow[];
        /** The Project's dev URL, which the Build tab links: its deployed build. Null when it names none. */
        devUrl: string | null;
      };
      /**
       * The Web view: the running prototypes whose dev server answers, oldest first. A rail while
       * there are none; the widest column once there is one; a tab strip, by purpose, once there
       * are two. It shows one of them (`shown`): the first, until the owner switches by click or
       * by voice. The others keep running.
       */
      web: { prototypes: PrototypeView[] };
    };

/** One released Ticket, as the Build tab shows it. */
export interface BuildRow {
  number: number;
  title: string;
  state: BuildState;
  /** The Ticket on GitHub; null before GitHub is first read. */
  url: string | null;
  /** Its open, or else merged, pull request; null when it has neither. */
  pullUrl: string | null;
}

/** A running prototype, as the Web view shows it. */
export interface PrototypeView {
  /** Its Job's purpose. */
  purpose: string;
  /** Where its dev server answers, on this Mac. */
  url: string;
  /** The Web view shows this one; exactly one is shown while any run. */
  shown: boolean;
}

/** Where a key in use comes from: the environment, `~/.config/riffbook/.env`, or Voice settings. */
export type KeySource = "environment" | "env-file" | "saved";

/** One vendor key as Voice settings shows it. */
export interface KeyStatus {
  /** Where the key in use comes from; undefined when it is set nowhere. */
  source: KeySource | undefined;
  /** It can be entered in Voice settings: no higher place sets it. */
  editable: boolean;
  /** Where it comes from, or, when it is missing, the ways to set it. */
  note: string;
}

export interface ViewModel {
  screen: Screen;
  /** The voice front, the same on every screen. */
  voice: {
    settings: VoiceSettings;
    mic: MicState;
    /** Whether a Deepgram key is set anywhere (see `keys`). The key itself never leaves the agent host. */
    hasDeepgramKey: boolean;
    /** Whether an Azure Speech key and region are set together anywhere; the key never leaves the agent host. */
    hasAzureSpeechKey: boolean;
    /** Where each key comes from, for Voice settings. */
    keys: { deepgram: KeyStatus; azureSpeech: KeyStatus };
    /** The agent's voice. */
    speech: {
      /** Its lines are shown, never spoken: a Session runs by text. */
      muted: boolean;
      /** A line or the thinking cue is playing now: Hush has something to stop. */
      speaking: boolean;
      /** The open Session is Paused: the agent holds everything it would say, until Play. */
      paused: boolean;
      /** The Interviewer is working on the owner's turn: Skip has something to stop. */
      working: boolean;
    };
    /**
     * One line saying what is happening now, over the conversation controls, such as
     * "Paused · mic muted · 2 questions waiting" or "Listening · agent thinking"; "" outside a
     * Session open to talk in.
     */
    status: string;
  };
}
