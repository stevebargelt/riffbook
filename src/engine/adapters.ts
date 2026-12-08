// The Session engine's only ways to reach the world. It has no vendor code of its own:
// each real adapter lives in the agent host, and each has a fake in ./fakes for tests.
// The engine uses the clock, turn events, keys and Jobs today; the others are given to it
// now so that the tickets that bring them (voice out, Spec and Tickets, prototypes) fill
// them in without changing how the engine is built.

/** Time, owned here so the engine never reads `Date` or timers itself. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Calls `callback` once after `ms`; the returned function cancels it. */
  setTimeout(callback: () => void, ms: number): () => void;
}

/** Speech-to-text turn events, shaped like Deepgram Flux's. */
export type TurnEvent =
  | { type: "StartOfTurn" }
  | { type: "Update"; transcript: string }
  | { type: "EndOfTurn"; transcript: string };

/** What speech-to-text is tuned with; each change applies to the open stream at once. */
export interface TurnDetection {
  /** Flux `eot_threshold`: how sure Flux must be that a turn has ended, 0.5 to 0.9. */
  eotThreshold: number;
  /** Flux `keyterm`s: Project names and domain words Flux should expect to hear. */
  keyterms: string[];
}

/** Speech-to-text (Deepgram Flux): mic audio in, turn events out. */
export interface TurnEvents {
  /** Calls `handler` for each event until the returned function is called. */
  subscribe(handler: (event: TurnEvent) => void): () => void;
  /** One 80 ms frame of 16 kHz mono linear16 mic audio. */
  sendAudio(frame: ArrayBuffer): void;
  /** Flux `ForceEndTurn`: end the turn being spoken now. */
  forceEndTurn(): void;
  /** Applies new tuning to the stream, live. */
  configure(detection: TurnDetection): void;
}

/** The owner's vendor keys, kept outside the repo. The engine never reads a key back. */
export interface Keys {
  hasDeepgramKey(): boolean;
  setDeepgramKey(key: string): void;
}

/** Text-to-speech. */
export interface Speech {
  speak(text: string): void;
  stop(): void;
}

/** How urgent a queued question is; the queue asks blocking ones first. */
export type QuestionTag = "blocking" | "useful" | "nice-to-know";

/** What a Job's `ask` tool carries: one question for the owner. */
export interface AskedQuestion {
  /** The one sentence said aloud, recommended answer last. */
  spoken: string;
  tag: QuestionTag;
  recommended: string;
  /** Shown in the Questions tab, never spoken. */
  longForm: string;
}

/** Why a Job's `drop` tool resolves or withdraws one of its own questions. */
export type DropReason = "answered" | "stale" | "rewritten";

/** Why a Job stopped for good. */
export type JobFailure = { kind: "not-logged-in" } | { kind: "error"; message: string };

/**
 * What a running Job can do to the Session: its `ask`, `drop` and `reply` tools, its
 * streamed text, and its end. The engine hands each Job its own, so every call is known
 * to come from that Job.
 */
export interface JobCalls {
  /** Queues one question and returns its id. */
  ask(question: AskedQuestion): { id: string };
  /** Resolves one of the Job's own open questions; any other id is refused. */
  drop(id: string, reason: DropReason): { ok: true } | { ok: false; error: string };
  /** A direct answer to the owner, shown now. Interviewer only. */
  reply(spoken: string): void;
  /** A piece of the Job's text output, for the Work pane. */
  text(delta: string): void;
  /** The Job has stopped and will make no more calls. */
  failed(failure: JobFailure): void;
}

/** What to start a Job on. */
export interface JobSpec {
  /** The Skill it runs, as `<plugin>:<skill>`. */
  skill: string;
  /** The Interviewer gets the voice contract appended to its system prompt. */
  interviewer: boolean;
}

/** One running Job (a long-lived Agent SDK query in streaming-input mode). */
export interface Job {
  /** Sends a message that starts a turn. */
  sendTurn(text: string): void;
  /** Sends the owner's turn so far, while they are still speaking, as a message that starts no turn. */
  sendLiveWords(text: string): void;
  /** Stops the Job and its subprocess. */
  close(): void;
}

/** Starts the Session's Jobs. */
export interface Jobs {
  start(spec: JobSpec, calls: JobCalls): Job;
}

/** An issue to open in the Project's issue tracker. */
export interface NewIssue {
  title: string;
  body: string;
  labels: string[];
}

export interface IssueTracker {
  createIssue(issue: NewIssue): Promise<{ number: number }>;
}

/** Runs prototypes for the Web view. */
export interface PrototypeRunner {
  start(purpose: string): void;
  stop(purpose: string): void;
}

export interface SessionAdapters {
  clock: Clock;
  turnEvents: TurnEvents;
  keys: Keys;
  speech: Speech;
  jobs: Jobs;
  issues: IssueTracker;
  prototypes: PrototypeRunner;
}
