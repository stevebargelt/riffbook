// The Session engine's only ways to reach the world. It has no vendor code of its own:
// each real adapter lives in the agent host, and each has a fake in ./fakes for tests.
// The engine uses every one of them.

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

/** The names of the owner's vendor keys, the same in the environment, the `.env` file and the store. */
export type KeyName = "DEEPGRAM_API_KEY" | "AZURE_SPEECH_KEY" | "AZURE_SPEECH_REGION";

/** Some of the owner's vendor keys, by name. */
export type KeyValues = Partial<Record<KeyName, string>>;

/**
 * The owner's vendor keys from each place they can be set, kept outside the repo and never in
 * `process.env`. The engine decides which place wins (see `keys.ts`); it never sends a key out.
 */
export interface Keys {
  /** Set in the environment Riffbook was started in. */
  environment(): KeyValues;
  /** Set in `~/.config/riffbook/.env`. */
  envFile(): KeyValues;
  /** Saved in Voice settings. */
  saved(): KeyValues;
  /** Whether keys entered in Voice settings can be saved: false where nothing can encrypt them. */
  canSave(): boolean;
  /** Saves keys entered in Voice settings, over those saved before. */
  save(change: KeyValues): void;
  /**
   * Calls `listener` when the saved keys, or whether keys can be saved, change other than by
   * `save` as asked: a save that failed takes back the key it showed as saved.
   */
  onSavedChange(listener: () => void): void;
}

/**
 * Text-to-speech (Azure AI Speech; ElevenLabs is the documented swap behind this same interface).
 * One thing plays at a time.
 */
export interface Speech {
  /**
   * Starts saying `text` aloud, stopping anything playing, and calls `done` once it has all been
   * heard. `done` is never called for a line that `stop` or another `speak` cut short.
   */
  speak(text: string, done: () => void): void;
  /** Plays the soft thinking cue until `speak` or `stop`. */
  thinkingCue(): void;
  /**
   * Stops whatever is playing at once. Returns how many characters of the line being spoken had
   * been heard (from word-boundary timings where the vendor gives them, else playback position);
   * 0 when no line was playing.
   */
  stop(): number;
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
  /** The owner's turn is a direct question to the Interviewer: a thinking cue plays until its `reply`. */
  thinking(): void;
  /** A direct answer to the owner, said now. Interviewer only. */
  reply(spoken: string): void;
  /** A piece of the Job's text output, for the Work pane. */
  text(delta: string): void;
  /**
   * The Job sent something (text, a tool call, a tool's result): it is still at work. A pull that
   * waits for its turns to end waits while this keeps coming.
   */
  working(): void;
  /** The Job changes course because of something the owner said; shown in Activity. */
  changedCourse(why: string): void;
  /**
   * A background Job's stated purpose is done: `spoken` is the one sentence that tells the owner,
   * said once at the next gap. The Job is then closed. Ignored from the Interviewer.
   */
  finished(spoken: string): void;
  /**
   * Writes the Session's Spec: its title and whole body, in Markdown. The first call puts the
   * Spec's creation on screen for the owner to confirm; once it is filed, each call rewrites it in
   * place, with a short update comment. One Spec per Session, never more.
   */
  writeSpec(spec: { title: string; body: string }): RouteResult;
  /**
   * Proposes one settled Ticket: filed as a sub-issue of the Spec and released to the agent runner
   * (`ready-for-agent`) once the owner confirms it on screen. Refused before the Spec is filed.
   * `prototype` is the purpose of the running prototype whose area it is in, or null: while that
   * prototype runs, the Ticket is filed held, without `ready-for-agent`, until it stops or the
   * owner releases it.
   */
  fileTicket(ticket: { title: string; body: string; prototype: string | null }): RouteResult;
  /**
   * The Job's turn has ended: a prototype Job's prototype is committed and pushed as it now is.
   */
  turnEnded(): void;
  /**
   * A prototype Job's `screenshot` tool: its prototype as the Web view shows it, a PNG, or why
   * there is none (no prototype running yet, or not a prototype Job).
   */
  screenshot(): Promise<Screenshot>;
  /** The Job has stopped and will make no more calls. */
  failed(failure: JobFailure): void;
}

/** A screenshot of a prototype: its PNG, base64-encoded, or why there is none. */
export type Screenshot = { ok: true; png: string } | { ok: false; error: string };

/** What to start a Job on. */
export interface JobSpec {
  /** The Skill it runs, as `<plugin>:<skill>`. */
  skill: string;
  /** What the Job is for, shown in the Activity tab. */
  purpose: string;
  /** The Interviewer gets the voice contract appended to its system prompt. */
  interviewer: boolean;
  /** The Skills the Job may use: the Playbook's allowed list, its own Skill among them. */
  skills: string[];
  /**
   * For a Job on a Skill of the Playbook's Prototype Step, the Session whose prototype worktree
   * it writes in, and its own prototype's folder there, the one place it may write files. `null`
   * for every other Job, which only reads.
   */
  writesPrototypeOf: Pick<PrototypeRequest, "projectPath" | "sessionId" | "folder"> | null;
}

/** One running Job (a long-lived Agent SDK query in streaming-input mode). */
export interface Job {
  /** Sends a message that starts a turn. */
  sendTurn(text: string): void;
  /** Sends the owner's turn so far, while they are still speaking, as a message that starts no turn. */
  sendLiveWords(text: string): void;
  /** Stops the turn the Job is working on; the Job stays open for the next one. */
  interrupt(): void;
  /** Stops the Job and its subprocess. */
  close(): void;
}

/** What one routing call gets back: done, or refused with why. */
export type RouteResult = { ok: true } | { ok: false; error: string };

/**
 * What the Conductor can do to the Session: its routing tools, its streamed notes and
 * its end. Each routing call says whether the owner asked for it in so many words; an
 * owner's override is recorded as a Decision. The engine refuses any routing while the
 * owner is talking: the Conductor routes only at turn end.
 */
export interface ConductorCalls {
  /** Starts a background Job on an allowed Skill, unless a running Job has the same purpose. */
  startJob(job: { skill: string; purpose: string; byOwner: boolean }): RouteResult;
  /** Stops the running background Job with this purpose. */
  stopJob(job: { purpose: string; byOwner: boolean }): RouteResult;
  /**
   * Makes `skill` the Interviewer, announcing it with `line` before its first question.
   * Refused while the Interviewer is pinned, unless the owner asked; the first refusal of each
   * pin queues the switch for the owner as one nice-to-know question.
   */
  switchInterviewer(to: { skill: string; line: string; byOwner: boolean }): RouteResult;
  /** The owner pins the current Interviewer (or `skill`, switching to it first). */
  pin(to: { skill: string | null; line: string }): RouteResult;
  /** The owner releases the pin. */
  unpin(): RouteResult;
  /** The owner asked how it's going: Riffbook says where the Session's Jobs stand, now. */
  status(): RouteResult;
  /**
   * The owner asked to see another running prototype ("show me the settings one"): the Web view
   * shows the one whose Job has this purpose, and keeps showing it until they switch again.
   */
  showPrototype(prototype: { purpose: string }): RouteResult;
  /** The owner releases a held Ticket by voice: it gets `ready-for-agent` now. */
  releaseTicket(ticket: { number: number }): RouteResult;
  /**
   * The owner said "pull in main": each running prototype's branch is rebased onto freshly fetched
   * `main`, and its Job told. Refused while no prototype runs.
   */
  pullInMain(): RouteResult;
  /** A piece of the Conductor's text output, for the Activity tab. */
  text(delta: string): void;
  /** The Conductor has stopped and will make no more calls. */
  failed(failure: JobFailure): void;
}

/** Starts the Session's Jobs. */
export interface Jobs {
  start(spec: JobSpec, calls: JobCalls): Job;
  /** Starts the Conductor: no Skill of its own, only the routing tools. */
  startConductor(calls: ConductorCalls): Job;
}

/** An issue to open in the Project's issue tracker. */
export interface NewIssue {
  title: string;
  body: string;
  labels: string[];
}

/**
 * The issue tracker of a Project's repo (GitHub, through the owner's `gh`). `repo` is the Project's
 * folder, a clone of the repo. Each call rejects with an Error saying why when it fails.
 */
export interface IssueTracker {
  createIssue(repo: string, issue: NewIssue): Promise<{ number: number }>;
  /** Replaces the issue's title and body. */
  editIssue(repo: string, number: number, change: { title: string; body: string }): Promise<void>;
  comment(repo: string, number: number, body: string): Promise<void>;
  /** Makes `child` a native sub-issue of `parent`. */
  addSubIssue(repo: string, parent: number, child: number): Promise<void>;
  addLabels(repo: string, number: number, labels: string[]): Promise<void>;
  /** Where the issue stands on GitHub now, with the pull requests that will close it. */
  readIssue(repo: string, number: number): Promise<IssueOnGitHub>;
  /** Closes the issue as completed. */
  closeIssue(repo: string, number: number): Promise<void>;
  /** The web address of the repo's branch `branch` on GitHub. */
  branchUrl(repo: string, branch: string): Promise<string>;
  /** The pull requests merged into the repo's `main`, newest first: the last `MERGED_PULLS` of them. */
  mergedPulls(repo: string): Promise<MergedPull[]>;
}

/** How many of the newest pull requests merged into `main` a prototype's Job is told of. */
export const MERGED_PULLS = 30;

/** A pull request merged into `main`. */
export interface MergedPull {
  number: number;
  title: string;
  url: string;
}

/** An issue as GitHub has it now. */
export interface IssueOnGitHub {
  url: string;
  /** Why it was closed; null while it is open. */
  closedAs: "completed" | "not-planned" | null;
  labels: string[];
  /** The pull requests that close it when merged, as GitHub lists them. */
  pulls: PullOnGitHub[];
}

export interface PullOnGitHub {
  number: number;
  url: string;
  draft: boolean;
  state: "open" | "closed" | "merged";
}

/** Where a released Ticket is with the agent runner, as its Build row says. */
export type BuildState =
  "waiting" | "agent working" | "draft PR" | "in review" | "needs you" | "merged" | "parked";

/** What a prototype is started for: its Job's purpose, in the open Session's Project. */
export interface PrototypeRequest {
  purpose: string;
  projectPath: string;
  sessionId: string;
  /**
   * The prototype's own folder in the Session's worktree, named for its purpose's words
   * (`the-settings-screen`): each prototype in a Session has one, so two run side by side (#93).
   */
  folder: string;
}

/** What a running prototype tells the Session. */
export interface PrototypeCalls {
  /**
   * The prototype's code is in `path`, its own folder in the Session's `worktree`, on `branch`:
   * its Job writes the prototype there.
   */
  folder(path: string, branch: string, worktree: string): void;
  /** Its dev server answers at `url`: the Web view can show it. */
  ready(url: string): void;
  /** A build or runtime error, as text, for the Job building the prototype to fix. */
  error(message: string): void;
  /** The owner picked an element in the prototype's page, in pick mode. */
  pick(element: PickedElement): void;
}

/**
 * An element the owner picked in a prototype's page, as the pick overlay of Riffbook's Vite plugin
 * reports it: where its JSX is written (`src/App.tsx:12:7`, null when untagged), a CSS selector
 * for it, its HTML (trimmed) and where it sits on the page, in CSS pixels.
 */
export interface PickedElement {
  loc: string | null;
  selector: string;
  html: string;
  bounds: { x: number; y: number; width: number; height: number };
}

/** What the owner picked in pick mode: the chip that goes with their next turn. */
export type Picked =
  | ({ kind: "prototype"; /** The prototype's Job's purpose. */ purpose: string } & PickedElement)
  | { kind: "spec-section"; heading: string; text: string }
  | { kind: "ticket"; number: number; title: string };

/** One running prototype. */
export interface Prototype {
  /**
   * Commits what its Job has written in the prototype folder, if anything, and pushes its branch.
   * Rejects with an Error saying why when that fails. Still works once stopped.
   */
  save(): Promise<void>;
  /**
   * Its page as the Web view shows it, a PNG, base64-encoded. Rejects with an Error saying why when
   * the Web view does not show it.
   */
  screenshot(): Promise<string>;
  /**
   * Commits what its Job has written, rebases its branch onto freshly fetched `main` and pushes it.
   * Resolves to the subjects of the commits on `main` the branch lacked, however they got there
   * (merged or pushed straight to it), newest first: none when `main` had nothing new. Rejects with
   * an Error saying why when that fails (a conflict leaves the branch as it was).
   */
  pullInMain(): Promise<string[]>;
  /** Stops its dev server; it makes no more calls. */
  stop(): void;
}

/** Runs prototypes for the Web view: one for each Job on a Skill of the Playbook's Prototype Step. */
export interface PrototypeRunner {
  start(request: PrototypeRequest, calls: PrototypeCalls): Prototype;
  /**
   * The Session ids whose prototype worktree folder or branch already exists for the Project at
   * `projectPath` (a local branch, or one on `origin` as last fetched), whatever the app data
   * holds: a new Session is numbered past them, so it never takes over an earlier one's prototype.
   */
  takenSessionIds(projectPath: string): string[];
}

/** A codebase a Session can be about: its folder, and the name it goes by. */
export interface ProjectRef {
  name: string;
  path: string;
  /**
   * Where its deployed build runs, as its line in home's `AGENTS.md` names it (`Dev URL: <url>`),
   * normalised (`new URL(…).href`); absent when the line names none, and the Build tab links none.
   */
  devUrl?: string;
}

/** What the Kit's `install-agent-action` did for an adopted repo. */
export interface Installed {
  /** The pull request it opened (or updated) with the runner's workflows; undefined when it opened none. */
  prUrl: string | undefined;
  /** What it printed, for the owner to read: missing secrets, notes. */
  output: string;
}

/**
 * Where Projects come from: the apps in home's `AGENTS.md`, each a repo the agent runner can
 * build. "New project…" and "Adopt repo…" add to that list.
 */
export interface ProjectSource {
  /** The apps in home's `AGENTS.md`: each pointer line whose folder exists. */
  apps(): ProjectRef[];
  /** The folder at `path` as a Project, or undefined when it is not a folder. */
  inspect(path: string): ProjectRef | undefined;
  /** Asks the owner for a folder (the "Adopt repo…" dialog); undefined when they cancel. */
  chooseFolder(): Promise<string | undefined>;
  /** The GitHub repo the clone at `path` pushes to, as `https://github.com/<owner>/<repo>`; undefined when it has none. */
  githubRemote(path: string): Promise<string | undefined>;
  /**
   * "Adopt repo…", once confirmed: adds the repo's pointer line to home's `AGENTS.md` (as
   * "New project…" writes it), then runs the Kit's `install-agent-action` for it with
   * `AGENT_HELPERS` set to home's `bin/`. Rejects with an Error saying why when a step fails.
   */
  adopt(project: ProjectRef, remote: string): Promise<Installed>;
  /** Where "New project…" clones a repo named `name`: `~/code/<name>`. */
  newProjectPath(name: string): string;
  /**
   * "New project…", all at once: creates the public GitHub repo `name`, described as
   * `whatItIs`, clones it to `newProjectPath(name)` and adds its pointer line to the `## Apps`
   * list in the home repo's `AGENTS.md`. Resolves to the new Project; rejects with an Error
   * saying why when `~/code/<name>` exists, home's `AGENTS.md` has no `## Apps` list, or a step
   * fails.
   */
  create(name: string, whatItIs: string): Promise<ProjectRef>;
}

export type SessionState = "Talking" | "Building" | "Done";

/** One line of a Session's transcript. */
export interface TranscriptEntry {
  id: string;
  speaker: "owner" | "agent";
  text: string;
  /** Milliseconds since the epoch, from the engine's clock. */
  at: number;
  /**
   * An agent line the owner cut off (talking over it, Hush or Stop): `text` is only what was heard.
   * Absent on lines heard whole, and on records written before cuts were kept.
   */
  cut?: true;
  /** What the owner pointed at with this turn, in pick mode. Absent on turns with no chip, and on agent lines. */
  pick?: Picked;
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
  /** The owner's overrides and pins, oldest first; absent on records written before they were kept. */
  decisions?: Decision[];
  /** The Session's Spec issue, once filed; absent before, and on records written before Specs. */
  spec?: FiledSpec;
  /** The Tickets filed under the Spec, oldest first; absent before the first. */
  tickets?: FiledTicket[];
  /**
   * The branch the Session's prototype is pushed on, once its worktree is; `linked` once the Spec
   * links it. Absent before, and on records written before prototypes were linked.
   */
  prototype?: { branch: string; linked?: true };
  transcript: TranscriptEntry[];
}

/** A Session's Spec as filed: its issue number and what it says now. */
export interface FiledSpec {
  number: number;
  title: string;
  body: string;
  /**
   * The summary of what was built has been commented on it, so a retry of closing it never posts
   * it twice. Absent before, and on records written before Specs were closed.
   */
  summarized?: true;
}

/** A Ticket filed under a Spec: its issue number and title. */
export interface FiledTicket {
  number: number;
  title: string;
  /**
   * Released to the agent runner (`ready-for-agent`). Absent on a Ticket GitHub refused to make a
   * sub-issue, and on records written before releases were kept: neither is followed in the Build tab.
   */
  released?: true;
  /**
   * Held: filed while a prototype with this purpose ran, so not yet released. It is released
   * when that prototype stops, when the owner releases it by voice, or when the Session is opened again.
   * Absent on every other Ticket, and on records written before Tickets were held.
   */
  held?: string;
  /** Where it was on GitHub when last read; absent before the first read. */
  build?: TicketBuild;
}

/** A released Ticket as last read from GitHub. */
export interface TicketBuild {
  state: BuildState;
  /** The Ticket's issue. */
  url: string;
  /** Its open, or else merged, pull request; null when it has neither. */
  pullUrl: string | null;
  /** Closed as completed. */
  completed: boolean;
}

/** An override or pin the owner made, as the Decisions tab lists it. */
export interface Decision {
  id: string;
  text: string;
  /** Milliseconds since the epoch, from the engine's clock. */
  at: number;
}

/** Riffbook's app data: kept outside every Project, so nothing in it is ever committed. */
export interface AppData {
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
  keys: Keys;
  speech: Speech;
  jobs: Jobs;
  issues: IssueTracker;
  prototypes: PrototypeRunner;
}
