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

/** The Session's running Jobs (Agent SDK queries). */
export interface Jobs {
  /** Sends the owner's finished turn to every running Job, starting a turn in each. */
  sendTurn(text: string): void;
  /** Sends the turn's words so far to every running Job, as a message that starts no turn. */
  sendLiveWords(text: string): void;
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
