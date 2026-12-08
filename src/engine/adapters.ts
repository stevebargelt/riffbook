// The Session engine's only ways to reach the world. It has no vendor code of its own:
// each real adapter lives in the agent host, and each has a fake in ./fakes for tests.
// The engine uses the clock, Jobs, the Projects and app data today; the others are given to it now so that the
// tickets that bring them (voice in, voice out, Spec and Tickets, prototypes) fill them in
// without changing how the engine is built.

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

export interface TurnEvents {
  /** Calls `handler` for each event until the returned function is called. */
  subscribe(handler: (event: TurnEvent) => void): () => void;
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

/** A codebase a Session can be about: its folder, and the name it goes by. */
export interface ProjectRef {
  name: string;
  path: string;
}

/** Where Projects come from: the git repos under `~/code`, and folders the owner picks. */
export interface ProjectSource {
  /** The git repos directly under `~/code`. */
  scan(): ProjectRef[];
  /** The folder at `path` as a Project, or undefined when it is not a folder. */
  inspect(path: string): ProjectRef | undefined;
  /** Asks the owner for a folder (the "Add folder…" dialog); undefined when they cancel. */
  chooseFolder(): Promise<string | undefined>;
}

export type SessionState = "Talking" | "Building" | "Done";

/** One line of a Session's transcript. */
export interface TranscriptEntry {
  id: string;
  speaker: "owner" | "agent";
  text: string;
  /** Milliseconds since the epoch, from the engine's clock. */
  at: number;
}

/** A Session as kept in app data: its record and transcript. Never its audio. */
export interface SessionRecord {
  /** Unique within its Project. */
  id: string;
  /** The Project's folder, fixed when the Session starts. */
  projectPath: string;
  state: SessionState;
  startedAt: number;
  playbook: string;
  /** The purposes of the Session's Jobs. */
  jobs: string[];
  transcript: TranscriptEntry[];
}

/** Riffbook's app data: kept outside every Project, so nothing in it is ever committed. */
export interface AppData {
  /** Folders added with "Add folder…", in the order they were added. */
  addedFolders(): string[];
  setAddedFolders(paths: string[]): void;
  /** The Project's Sessions it can read, in no particular order. */
  sessions(projectPath: string): SessionRecord[];
  /** Every Session id kept for the Project, including records it cannot read, so a new id never replaces one. */
  sessionIds(projectPath: string): string[];
  /** Writes the Session's record under its Project, replacing an earlier one with its id. */
  saveSession(record: SessionRecord): void;
}

export interface SessionAdapters {
  clock: Clock;
  projects: ProjectSource;
  appData: AppData;
  turnEvents: TurnEvents;
  speech: Speech;
  jobs: Jobs;
  issues: IssueTracker;
  prototypes: PrototypeRunner;
}
