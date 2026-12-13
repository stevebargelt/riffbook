// Fakes for every adapter, for tests that drive the Session engine from outside.
// Each records what the engine asked of it and behaves like the real one where it matters.

import type {
  AppData,
  Clock,
  ConductorCalls,
  Installed,
  IssueOnGitHub,
  IssueTracker,
  Job,
  JobCalls,
  Jobs,
  JobSpec,
  Keys,
  KeyValues,
  MergedPull,
  NewIssue,
  ProjectRef,
  ProjectSource,
  Prototype,
  PrototypeCalls,
  PrototypeRequest,
  PrototypeRunner,
  SessionAdapters,
  SessionRecord,
  Speech,
  TurnDetection,
  TurnEvent,
  TurnEvents,
} from "./adapters";
import { MERGED_PULLS } from "./adapters";
import { promised } from "../shared/promised";
import { voiceKeys } from "./keys";
import { BAD_REPO_NAME, isRepoName, NO_WHAT_IT_IS, oneLine } from "./repo-name";

/** A clock that moves only when the test calls `advance`, firing due timers in order. */
export class FakeClock implements Clock {
  private time: number;
  private nextId = 0;
  private timers: Array<{ id: number; due: number; callback: () => void }> = [];

  constructor(startAt: number) {
    this.time = startAt;
  }

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): () => void {
    const id = this.nextId++;
    // A negative delay fires at once, as the real clock's `setTimeout` treats it.
    this.timers.push({ id, due: this.time + Math.max(0, ms), callback });
    return () => {
      this.timers = this.timers.filter((timer) => timer.id !== id);
    };
  }

  advance(ms: number): void {
    const until = this.time + ms;
    for (;;) {
      const due = this.timers
        .filter((timer) => timer.due <= until)
        .sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.due;
      due.callback();
    }
    this.time = until;
  }
}

/**
 * Flux, played by the test: it emits the turn events, and records the audio, the
 * `ForceEndTurn`s and the tuning the engine sends.
 */
export class FakeTurnEvents implements TurnEvents {
  private handlers = new Set<(event: TurnEvent) => void>();
  readonly audio: ArrayBuffer[] = [];
  forcedEnds = 0;
  readonly configured: TurnDetection[] = [];

  subscribe(handler: (event: TurnEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  emit(event: TurnEvent): void {
    for (const handler of this.handlers) handler(event);
  }

  sendAudio(frame: ArrayBuffer): void {
    this.audio.push(frame);
  }

  forceEndTurn(): void {
    this.forcedEnds++;
  }

  configure(detection: TurnDetection): void {
    this.configured.push({ ...detection, keyterms: [...detection.keyterms] });
  }
}

/**
 * The keys in each place they can be set, in memory. Saving merges over what was saved, as the
 * real store does; tests set `environmentKeys` and `envFileKeys` to stand for the other two places.
 */
export class FakeKeys implements Keys {
  environmentKeys: KeyValues = {};
  envFileKeys: KeyValues = {};
  savedKeys: KeyValues = {};

  environment(): KeyValues {
    return { ...this.environmentKeys };
  }

  envFile(): KeyValues {
    return { ...this.envFileKeys };
  }

  saved(): KeyValues {
    return { ...this.savedKeys };
  }

  /** False to stand for a machine where nothing can encrypt a key. */
  canSaveKeys = true;

  canSave(): boolean {
    return this.canSaveKeys;
  }

  /**
   * Keeps only the vendor keys, trimmed and not blank, as the main process's store
   * (`src/main/saved-keys.ts`) does with `voiceKeys`.
   */
  save(change: KeyValues): void {
    this.savedKeys = { ...this.savedKeys, ...voiceKeys(change) };
  }

  private savedChangeListeners: Array<() => void> = [];

  onSavedChange(listener: () => void): void {
    this.savedChangeListeners.push(listener);
  }

  /** Stands for the store answering a save with other keys than were saved: a save that failed. */
  savedElsewhere(values: KeyValues): void {
    this.savedKeys = { ...values };
    for (const listener of this.savedChangeListeners) listener();
  }

  /** The Deepgram key saved in Voice settings. */
  get deepgramKey(): string | undefined {
    return this.savedKeys.DEEPGRAM_API_KEY;
  }

  /** The Azure Speech key and region saved in Voice settings. */
  get azureSpeechKey(): { key: string; region: string } | undefined {
    const { AZURE_SPEECH_KEY: key, AZURE_SPEECH_REGION: region } = this.savedKeys;
    return key && region ? { key, region } : undefined;
  }
}

/**
 * The agent's voice, played by the test: it records each line it is given and each cue, and the
 * test says how far playback got (`heard`) and when a line ends (`finish`). As the real one does,
 * it plays one thing at a time: a new line or `stop` cuts the one playing, whose `done` never comes.
 */
export class FakeSpeech implements Speech {
  readonly spoken: string[] = [];
  cues = 0;
  stops = 0;
  /** What is playing now: a line, the cue, or nothing. */
  playing: { text: string; done: () => void } | "cue" | null = null;
  /** Characters of the playing line heard so far; `stop` reports it. */
  heard = 0;

  speak(text: string, done: () => void): void {
    this.spoken.push(text);
    this.playing = { text, done };
    this.heard = 0;
  }

  thinkingCue(): void {
    this.cues++;
    this.playing = "cue";
  }

  stop(): number {
    this.stops++;
    const heard =
      this.playing !== null && this.playing !== "cue" ? Math.min(this.heard, this.playing.text.length) : 0;
    this.playing = null;
    this.heard = 0;
    return heard;
  }

  /** The line playing is heard to its end. */
  finish(): void {
    const playing = this.playing;
    if (playing === null || playing === "cue") throw new Error("no line is playing");
    this.playing = null;
    playing.done();
  }
}

/**
 * A Job the test scripts: it records the turns it is sent, and the test plays its tool
 * calls through `calls`, the same object the real adapter's `ask`, `drop` and `reply`
 * tools call. A real Job's subprocess can still finish a tool call after it is closed, so
 * the test may play calls after `close` too.
 */
export class FakeJob implements Job {
  readonly turns: string[] = [];
  readonly liveWords: string[] = [];
  closed = false;

  constructor(
    readonly spec: JobSpec,
    private readonly engineCalls: JobCalls,
  ) {}

  /** The Job's tool calls, as the engine receives them. */
  get calls(): JobCalls {
    return this.engineCalls;
  }

  sendTurn(text: string): void {
    // As the real Job does, a closed Job drops the turn.
    if (this.closed) return;
    this.turns.push(text);
  }

  sendLiveWords(text: string): void {
    if (this.closed) return;
    this.liveWords.push(text);
  }

  interrupts = 0;

  interrupt(): void {
    if (!this.closed) this.interrupts++;
  }

  close(): void {
    this.closed = true;
  }
}

/** The Conductor, scripted the same way: the test plays its routing calls through `calls`. */
export class FakeConductor implements Job {
  readonly turns: string[] = [];
  closed = false;

  constructor(readonly calls: ConductorCalls) {}

  sendTurn(text: string): void {
    if (this.closed) return;
    this.turns.push(text);
  }

  /** The engine sends live words to the Interviewer only. */
  sendLiveWords(): void {}

  /** Stop halts the Interviewer's turn, never the Conductor's. */
  interrupt(): void {}

  close(): void {
    this.closed = true;
  }
}

export class FakeJobs implements Jobs {
  /** The Skill Jobs, in the order they were started. */
  readonly started: FakeJob[] = [];
  /** Every Conductor started, the latest last. */
  readonly conductors: FakeConductor[] = [];

  start(spec: JobSpec, calls: JobCalls): FakeJob {
    const job = new FakeJob({ ...spec }, calls);
    this.started.push(job);
    return job;
  }

  startConductor(calls: ConductorCalls): FakeConductor {
    const conductor = new FakeConductor(calls);
    this.conductors.push(conductor);
    return conductor;
  }

  /** The Skill Jobs not yet closed. */
  running(): FakeJob[] {
    return this.started.filter((job) => !job.closed);
  }

  /** The running Conductor; throws if there is none. */
  conductor(): FakeConductor {
    const latest = this.conductors.at(-1);
    if (!latest || latest.closed) throw new Error("No Conductor is running.");
    return latest;
  }
}

/** One issue as the fake tracker holds it. */
export interface FakeIssue extends NewIssue {
  repo: string;
  number: number;
  comments: string[];
  /** The issues filed as its sub-issues, in the order they were added. */
  subIssues: number[];
  /** Why it was closed; null while open. Tests close Tickets by setting it. */
  closedAs: IssueOnGitHub["closedAs"];
  /** The pull requests that close it; tests open, draft and merge them here. */
  pulls: IssueOnGitHub["pulls"];
}

/**
 * GitHub's issues, held in memory: numbers issues from 1 in each repo, as a new GitHub repo
 * would. Like the real one, a call about an issue the repo does not have rejects, as does making
 * an issue a sub-issue of itself or of a second parent. Set `failing` to make every call reject.
 */
export class FakeIssueTracker implements IssueTracker {
  readonly issues: FakeIssue[] = [];
  failing: string | null = null;

  createIssue(repo: string, issue: NewIssue): Promise<{ number: number }> {
    return promised(() => {
      this.check();
      const number = this.issues.filter((i) => i.repo === repo).length + 1;
      this.issues.push({
        repo,
        number,
        ...issue,
        labels: [...issue.labels],
        comments: [],
        subIssues: [],
        closedAs: null,
        pulls: [],
      });
      return { number };
    });
  }

  editIssue(repo: string, number: number, change: { title: string; body: string }): Promise<void> {
    return promised(() => {
      Object.assign(this.issue(repo, number), change);
    });
  }

  comment(repo: string, number: number, body: string): Promise<void> {
    return promised(() => {
      this.issue(repo, number).comments.push(body);
    });
  }

  addSubIssue(repo: string, parent: number, child: number): Promise<void> {
    return promised(() => {
      const of = this.issue(repo, parent);
      this.issue(repo, child);
      if (parent === child || this.issues.some((i) => i.repo === repo && i.subIssues.includes(child)))
        throw new Error(`#${child} cannot be a sub-issue of #${parent}`);
      of.subIssues.push(child);
    });
  }

  addLabels(repo: string, number: number, labels: string[]): Promise<void> {
    return promised(() => {
      const issue = this.issue(repo, number);
      issue.labels = [...new Set([...issue.labels, ...labels])];
    });
  }

  readIssue(repo: string, number: number): Promise<IssueOnGitHub> {
    return promised(() => {
      const { closedAs, labels, pulls } = this.issue(repo, number);
      const name = repo.split("/").filter(Boolean).at(-1);
      return {
        url: `https://github.com/owner/${name}/issues/${number}`,
        closedAs,
        labels: [...labels],
        pulls: pulls.map((p) => ({ ...p })),
      };
    });
  }

  /** The issues `closeIssue` closed, in order. */
  readonly closed: number[] = [];

  closeIssue(repo: string, number: number): Promise<void> {
    return promised(() => {
      this.issue(repo, number).closedAs = "completed";
      this.closed.push(number);
    });
  }

  /** Like `gh browse --no-browser --branch`, in the repo named for the folder's last segment. */
  branchUrl(repo: string, branch: string): Promise<string> {
    return promised(() => {
      this.check();
      const name = repo.split("/").filter(Boolean).at(-1);
      return `https://github.com/owner/${name}/tree/${branch}`;
    });
  }

  /**
   * The pull requests merged into each repo's `main`, by the repo's folder, oldest first: tests
   * merge them here. Like `gh pr list`, `mergedPulls` gives the newest `MERGED_PULLS`, newest first.
   */
  readonly merged: Record<string, MergedPull[]> = {};

  mergedPulls(repo: string): Promise<MergedPull[]> {
    return promised(() => {
      this.check();
      return (this.merged[repo] ?? [])
        .slice(-MERGED_PULLS)
        .reverse()
        .map((p) => ({ ...p }));
    });
  }

  private check(): void {
    if (this.failing !== null) throw new Error(this.failing);
  }

  private issue(repo: string, number: number): FakeIssue {
    this.check();
    const found = this.issues.find((i) => i.repo === repo && i.number === number);
    if (!found) throw new Error(`no issue #${number} in ${repo}`);
    return found;
  }
}

/**
 * A prototype, scripted: the test plays its dev server's `ready` and errors through `calls`.
 * `saved` counts its saves and when each came (`stopped` at the time); set `saveFailing` to make
 * them reject. Like the real one, a screenshot rejects until the test sets `shown`, the PNG the Web
 * view shows (base64), and a save still works once stopped. `pulledIn` counts its pulls of `main`,
 * each resolving to `newOnMain`, the commits `main` has that its branch lacks (none by default);
 * set `pullFailing` to make them reject.
 */
export class FakePrototype implements Prototype {
  stopped = false;
  readonly saved: { stopped: boolean }[] = [];
  saveFailing: string | null = null;
  shown: string | null = null;
  pulledIn = 0;
  newOnMain: string[] = [];
  pullFailing: string | null = null;

  constructor(
    readonly request: PrototypeRequest,
    readonly calls: PrototypeCalls,
  ) {}

  save(): Promise<void> {
    return promised(() => {
      this.saved.push({ stopped: this.stopped });
      if (this.saveFailing !== null) throw new Error(this.saveFailing);
    });
  }

  screenshot(): Promise<string> {
    return promised(() => {
      if (this.shown === null) throw new Error("the Web view is not showing this prototype");
      return this.shown;
    });
  }

  pullInMain(): Promise<string[]> {
    return promised(() => {
      this.pulledIn++;
      if (this.pullFailing !== null) throw new Error(this.pullFailing);
      return [...this.newOnMain];
    });
  }

  stop(): void {
    this.stopped = true;
  }
}

export class FakePrototypeRunner implements PrototypeRunner {
  /** Every prototype started, in order. */
  readonly started: FakePrototype[] = [];

  start(request: PrototypeRequest, calls: PrototypeCalls): FakePrototype {
    const prototype = new FakePrototype({ ...request }, calls);
    this.started.push(prototype);
    return prototype;
  }

  /**
   * By Project path, the Session ids of the prototype worktree folders and branches that already
   * exist, as the real one reads them from disk and git: none until a test sets them.
   */
  readonly taken = new Map<string, string[]>();

  takenSessionIds(projectPath: string): string[] {
    return [...(this.taken.get(projectPath) ?? [])];
  }

  /** The prototypes not yet stopped. */
  running(): FakePrototype[] {
    return this.started.filter((p) => !p.stopped);
  }
}

/**
 * Home's `AGENTS.md` and the folders on disk. `listed` are the folders with a pointer line in
 * home's `AGENTS.md`; `folders` are other folders that exist; `remotes` maps a folder to its
 * GitHub repo; `devUrls` maps a listed folder to the dev URL its line names. Like the real one
 * (`listApps`), a dev URL counts only if it is `http` or `https`, and is normalised
 * (`new URL(…).href`). Like the real one (`inspectFolder`), a path is a Project only if it is
 * absolute and a folder; its path loses any trailing slash and it is named for its last segment.
 * `chooseFolder` answers with the next of `choices` (undefined: the owner cancelled).
 */
export class FakeProjectSource implements ProjectSource {
  listed: string[] = [];
  folders: string[] = [];
  remotes: Record<string, string> = {};
  devUrls: Record<string, string> = {};
  choices: Array<string | undefined> = [];

  apps(): ProjectRef[] {
    return this.listed.map((path) => {
      const devUrl = webAddress(this.devUrls[path]);
      return devUrl ? { ...asProject(path), devUrl } : asProject(path);
    });
  }

  inspect(path: string): ProjectRef | undefined {
    if (!path.startsWith("/")) return undefined;
    const folder = path.replace(/(.)\/+$/, "$1");
    return this.listed.includes(folder) || this.folders.includes(folder) ? asProject(folder) : undefined;
  }

  chooseFolder(): Promise<string | undefined> {
    return promised(() => {
      return this.choices.shift();
    });
  }

  githubRemote(path: string): Promise<string | undefined> {
    return promised(() => {
      return this.remotes[path];
    });
  }

  /** Each `adopt`, in order. */
  readonly adopted: Array<{ project: ProjectRef; remote: string }> = [];
  /** When set, `adopt` fails with this message, as the real one does when the installer fails. */
  adoptFailure: string | undefined;
  /** What the installer printed; its pull request is the first URL in it, as for the real one. */
  installerOutput =
    "workflows: https://github.com/owner/side-project/pull/1\nlabel ready-for-agent: created\n";

  /**
   * Like the real one (`repoAdopter`): the pointer line is added (once) before the installer
   * runs, so a failing installer still leaves the repo listed.
   */
  adopt(project: ProjectRef, remote: string): Promise<Installed> {
    return promised(() => {
      this.adopted.push({ project: { ...project }, remote });
      if (!this.listed.includes(project.path)) this.listed.push(project.path);
      if (this.adoptFailure !== undefined) throw new Error(this.adoptFailure);
      const prUrl = this.installerOutput.match(/https:\/\/github\.com\/\S+?\/pull\/\d+/)?.[0];
      return { prUrl, output: this.installerOutput };
    });
  }

  /** The repos `create` made, in order. */
  readonly created: Array<{ name: string; whatItIs: string }> = [];
  /** When set, `create` fails with this message, as the real one does when `gh` fails. */
  createFailure: string | undefined;

  newProjectPath(name: string): string {
    return `${CODE_DIR}/${name}`;
  }

  /**
   * Like the real one (`newProjectCreator`), refuses a name `isRepoName` refuses, an empty
   * `oneLine(whatItIs)` and a path already taken, with the same messages; else the clone is
   * listed in home's `AGENTS.md`.
   */
  create(name: string, whatItIsText: string): Promise<ProjectRef> {
    return promised(() => {
      if (!isRepoName(name)) throw new Error(`${JSON.stringify(name)}: ${BAD_REPO_NAME}`);
      const whatItIs = oneLine(whatItIsText);
      if (whatItIs === "") throw new Error(NO_WHAT_IT_IS);
      const folder = this.newProjectPath(name);
      if (this.listed.includes(folder) || this.folders.includes(folder)) {
        throw new Error(`~/code/${name} already exists`);
      }
      if (this.createFailure !== undefined) throw new Error(this.createFailure);
      this.created.push({ name, whatItIs });
      this.listed.push(folder);
      return asProject(folder);
    });
  }
}

/** The fake `~/code`. */
const CODE_DIR = "/Users/owner/code";

function asProject(path: string): ProjectRef {
  return { name: path.split("/").filter(Boolean).at(-1) ?? path, path };
}

/** `named` normalised (`new URL(…).href`) if it is an `http` or `https` URL; otherwise undefined. */
function webAddress(named: string | undefined): string | undefined {
  if (named === undefined) return undefined;
  try {
    const url = new URL(named);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * App data in memory. Like the files the real one writes, what goes in is copied, so a record
 * changed after saving is not changed in the store. Share one between two engines to stand in
 * for closing and reopening Riffbook.
 */
export class FakeAppData implements AppData {
  private records: SessionRecord[] = [];

  sessions(projectPath: string): SessionRecord[] {
    return this.records.filter((r) => r.projectPath === projectPath).map((r) => structuredClone(r));
  }

  sessionIds(projectPath: string): string[] {
    return this.sessions(projectPath).map((r) => r.id);
  }

  saveSession(record: SessionRecord): void {
    const kept = this.records.filter((r) => !(r.projectPath === record.projectPath && r.id === record.id));
    this.records = [...kept, structuredClone(record)];
  }
}

export function createFakeAdapters(options: { startAt: number; appData?: FakeAppData }) {
  const clock = new FakeClock(options.startAt);
  const projects = new FakeProjectSource();
  const appData = options.appData ?? new FakeAppData();
  const turnEvents = new FakeTurnEvents();
  const keys = new FakeKeys();
  const speech = new FakeSpeech();
  const jobs = new FakeJobs();
  const issues = new FakeIssueTracker();
  const prototypes = new FakePrototypeRunner();
  const adapters: SessionAdapters = {
    clock,
    projects,
    appData,
    turnEvents,
    keys,
    speech,
    jobs,
    issues,
    prototypes,
  };
  return { adapters, clock, projects, appData, turnEvents, keys, speech, jobs, issues, prototypes };
}
