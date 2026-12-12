import type {
  AskedQuestion,
  BuildState,
  ConductorCalls,
  Decision,
  FiledSpec,
  FiledTicket,
  IssueOnGitHub,
  Job,
  JobCalls,
  JobFailure,
  Picked,
  ProjectRef,
  Prototype,
  QuestionTag,
  RouteResult,
  SessionAdapters,
  SessionRecord,
  TicketBuild,
  TranscriptEntry,
  TurnEvent,
} from "./adapters";
import { MERGED_PULLS } from "./adapters";
import { azureSpeechKey, azureSpeechKeyStatus, deepgramKey, deepgramKeyStatus } from "./keys";
import type { Playbook } from "./playbook";
import { pointedAt, specSections } from "./pointing";
import { BAD_REPO_NAME, isRepoName, NO_WHAT_IT_IS, oneLine } from "./repo-name";
import type {
  BuildRow,
  ConfirmView,
  JobView,
  MicState,
  QuestionView,
  Screen,
  SessionSummary,
  ViewModel,
  VoiceSettings,
} from "./view-model";

/** The mic controls the owner can change; `live` follows from them. */
export type MicChange = Partial<Omit<MicState, "live">>;

/** The voice front's starting settings, from the spec's Voice front decisions. */
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { holdMs: 1_500, eotThreshold: 0.7, keyterms: [] };

const MAX_HOLD_MS = 10_000;
/**
 * How long a Job must be quiet (no turn sent or ended, no text) before what waits for its turns to
 * end runs anyway: the Agent SDK can end two turns with one result, so a count of them can stick.
 */
const JOB_QUIET_MS = 60_000;
/** "go ahead" as words of their own at the end of what was said, so "go ahead and add login" is not it. */
const GO_AHEAD = /\bgo ahead\W*$/i;

const TITLE_LENGTH = 60;

const TAG_ORDER: Record<QuestionTag, number> = { blocking: 0, useful: 1, "nice-to-know": 2 };

const NOT_LOGGED_IN =
  "Riffbook uses your Claude login and found none. Run `claude auth login` in a terminal, then send your turn again.";

const INTERVIEWER_PURPOSE = "interview the owner";
const CONDUCTOR_PURPOSE = "choose the Interviewer and start and stop Jobs";
const MID_TURN = "The owner is still talking: route only at turn end.";
/** The label that releases a Ticket to the agent runner. */
export const READY_FOR_AGENT = "ready-for-agent";
/** The agent runner's labels on a Ticket it is working on, that waits on the owner, and that it parked. */
const AGENT_WORKING = "agent-working";
const NEEDS_OWNER = "needs-owner";
const READY_FOR_HUMAN = "ready-for-human";
const NO_LINE = "A new Interviewer needs its one line announcing it.";

/**
 * The Session engine: every rule of a Session, behind this interface. The agent host
 * drives it with what the owner does and renders what it reports through `onViewModel`.
 *
 * Riffbook opens on the Project picker. Picking a Project opens its home, which lists its
 * Sessions; from there the owner starts a Session or opens one. A Session belongs to the
 * Project it was started in for good, and is kept in app data with its transcript. The
 * open Session's first turn, typed or spoken, starts its Interviewer and the Conductor; leaving
 * the Session closes every Job it started. The mic is heard only while a Session is open and
 * not Done.
 */
export interface SessionEngine {
  /** Back to the Project picker, reading home's `AGENTS.md` again. */
  showProjects(): void;
  /** Opens the home of a Project in the picker's list. Any other path is ignored. */
  pickProject(path: string): void;
  /**
   * "Adopt repo…" on the picker: asks the owner for a local clone. One already in the list opens
   * its home; one with no GitHub remote is refused, saying why; any other comes up for the
   * on-screen confirm. Ignored on any other screen.
   */
  adoptRepo(): Promise<void>;
  /**
   * The adopt confirm, clicked: adds the repo's pointer line to home's `AGENTS.md` and runs the
   * Kit's installer for it, then shows its pull request and what is left for the owner. Only
   * from the confirm; never by voice.
   */
  confirmAdopt(): Promise<void>;
  /**
   * "New project…" on the picker: asks for the new repo's name and what it is. From its confirm,
   * goes back to them, keeping them. Ignored on any other screen.
   */
  newProject(): void;
  /**
   * Names the new Project and says what it is; a good name that is free under `~/code`, with a
   * few words of what it is, brings up the on-screen confirm.
   */
  nameNewProject(name: string, whatItIs: string): void;
  /**
   * The on-screen confirm, clicked: creates the public GitHub repo, its clone in `~/code` and its
   * pointer line in the home repo's `AGENTS.md`, then opens the new Project's home. Only from the
   * confirm; never by voice.
   */
  createNewProject(): Promise<void>;
  /** Back to the open Session's Project home (the breadcrumb's Project). */
  showProjectHome(): void;
  /** Starts a Session in the Project whose home is showing, Talking. */
  newSession(): void;
  /** Opens one of the showing Project's Sessions: Done ones to read, others to continue. */
  openSession(id: string): void;
  /** The owner typed a turn in the open Session and sent it. Blank turns are ignored. */
  typedTurn(text: string): void;
  /** One frame of mic audio; it reaches speech-to-text only while the mic is live. */
  audio(frame: ArrayBuffer): void;
  /** The owner muted or unmuted the mic, switched its mode, or pressed or let go the talk key. */
  setMic(change: MicChange): void;
  /** The owner changed voice settings. Each applies at once; a value out of range is ignored. */
  changeSettings(change: Partial<VoiceSettings>): void;
  /** Esc: the agent stops speaking at once and drops what it had left to say; work goes on. */
  hush(): void;
  /** Shift-Esc or Skip: hushes, and halts the Interviewer's turn, so it owes the owner nothing. */
  stopTurn(): void;
  /**
   * Pause (true) or Play (false), in a Session open to talk in. Pause stops the agent's voice at
   * once, puts the question it was asking back at the top of the queue, and mutes the mic; while
   * Paused every line the agent would say is shown, not spoken, and the Jobs work on. Play asks the
   * top queued question at once, and puts the mic back as it was before Pause, unless the owner
   * muted or unmuted it while Paused. Leaving the Session ends the pause.
   */
  setPaused(paused: boolean): void;
  /** Mute for the agent's voice, apart from the mic's: its lines are shown, never spoken. */
  setVoiceMuted(muted: boolean): void;
  /**
   * The owner entered their Azure Speech key and its region (letters and digits, such as `eastus`).
   * A blank key or a region that is not one is ignored.
   */
  setAzureSpeechKey(key: string, region: string): void;
  /** The owner entered their Deepgram key. A blank one is ignored. */
  setDeepgramKey(key: string): void;
  /**
   * The owner clicked an on-screen confirm in the open Session: creates the Spec issue, or files a
   * Ticket as a sub-issue of the Spec and releases it (`ready-for-agent`), or holds it while a
   * prototype on its area runs. The only way anything a
   * Job proposes leaves the Mac; a spoken or typed "yes" never does it. Any other id is ignored.
   */
  confirm(id: string): Promise<void>;
  /**
   * The owner clicked a tab of the Web view: it shows the prototype whose Job has this purpose,
   * until they switch again. A purpose the Web view does not have is ignored.
   */
  showPrototype(purpose: string): void;
  /** The owner turned down an on-screen confirm: nothing is filed. */
  decline(id: string): void;
  /**
   * Pick mode on or off, in a Session open to talk in. While it is on, the next pick (a Spec
   * section, a Ticket, or an element in a running prototype's page) becomes the chip and ends it.
   */
  setPicking(on: boolean): void;
  /**
   * The owner picked a Spec section, by its place in `work.specSections` and its heading, or a
   * filed Ticket, by its number. Ignored out of pick mode, and for one that is not there (a
   * section whose heading is no longer the one at that place). A prototype's picks come through
   * its runner.
   */
  pick(
    target: { kind: "spec-section"; index: number; heading: string } | { kind: "ticket"; number: number },
  ): void;
  /** The owner took the chip off before speaking: their next turn goes without it. */
  dropChip(): void;
  /**
   * Reads from GitHub every released Ticket of each Session that is Building, or open with Tickets
   * released, in every Project, for their Build rows. A Building Session whose Tickets are all
   * completed is Done: its Spec gets a comment listing the merged pull requests, and is closed.
   * Resolves to whether any Session still needs following (it is Building, or a released Ticket of
   * it is not yet completed), so the caller knows whether to check again, and the macOS
   * notifications to show: a Ticket that has come to need the owner (`needs-owner`) or been parked
   * (`ready-for-human`), and a Spec whose Build rows have all come to say merged. Nothing else.
   * A check called while one runs waits for that one.
   */
  checkBuild(): Promise<BuildCheck>;
  /** A copy of what the panes should show now. */
  viewModel(): ViewModel;
  /** Calls `listener` with the new view model after each change, until unsubscribed. */
  onViewModel(listener: (viewModel: ViewModel) => void): () => void;
}

/** What one `checkBuild` found. */
export interface BuildCheck {
  building: boolean;
  notices: BuildNotice[];
}

/** One macOS notification. */
export interface BuildNotice {
  title: string;
  body: string;
}

/** A Ticket's row coming to one of these states is news to the owner; the rest wait for them to look. */
const NEWS: Partial<Record<BuildState, string>> = { "needs you": "needs you", parked: "is parked" };

type Place =
  | { kind: "projects"; projects: ProjectRef[] }
  | { kind: "project"; project: ProjectRef }
  | NewProject
  | Adopt
  | { kind: "session"; project: ProjectRef; record: SessionRecord; sitting: Sitting };

type NewProject = Extract<Screen, { kind: "new-project" }>;
type Adopt = Extract<Screen, { kind: "adopt" }>;

/** What an open Session holds while it is open, and drops when the owner leaves it. */
interface Sitting {
  questions: Question[];
  notice: string | null;
  /** Every Job of this sitting, the Conductor included, oldest first. */
  jobs: JobRecord[];
  interviewer: JobRecord | null;
  conductor: JobRecord | null;
  interviewerSkill: string;
  pinned: boolean;
  /** The line that announces a new Interviewer, said before its first question or reply. */
  announcement: { line: string; for: number } | null;
  /** The owner's last turn has not had its one line yet. */
  owed: boolean;
  /** Finished background Jobs' lines, said once at the next gap. */
  unsaid: string[];
  /** "Pull in main" outcomes held while the owner talks, said once they are quiet. */
  pulled: string[];
  /** The id of the Conductor's queued suggestion to switch away from the pinned Interviewer. */
  suggestion: string | null;
  /** The Conductor has made its one suggestion during this pin. */
  suggested: boolean;
  /** The agent line being spoken now, if any. */
  playing: TranscriptEntry | null;
  /** The question whose line is playing, if one is: Pause puts it back in the queue. */
  playingQuestion: Question | null;
  /**
   * Lines waiting for the one playing to end; each joins the transcript as it starts. `question` is
   * the question a line asks, if it asks one.
   */
  lineup: Array<{ text: string; question: Question | null }>;
  /** The Interviewer took the turn as a direct question and its `reply` has not come. */
  thinking: boolean;
  /** The thinking cue is playing. */
  cueing: boolean;
  /** Stop halted the owner's last turn: until their next turn, a late line is shown, not spoken. */
  halted: boolean;
  /**
   * Paused: every line the agent would say is shown, not spoken, and no question is asked until
   * Play. `micBefore` is whether the mic was muted before Pause muted it; `micTouched`, whether the
   * owner muted or unmuted it since, so Play leaves it as they set it. Null when not paused.
   */
  paused: { micBefore: boolean; micTouched: boolean } | null;
  /** A question Pause cut off, asked before any other once it plays. */
  first: Question | null;
  /** What Jobs want filed, waiting on the owner's on-screen confirm; dropped when they leave. */
  confirms: ConfirmView[];
  /** Pick mode is on. */
  picking: boolean;
  /** What the owner picked, for their next turn. */
  chip: Picked | null;
  /**
   * The prototypes running in this sitting, oldest first. Each outlives the Jobs that work on it,
   * until the owner stops it or leaves the Session (#105).
   */
  prototypes: PrototypeRecord[];
  /**
   * The id of the prototype the Web view shows: the first to answer, until the owner switches.
   * When it stops, the oldest prototype left is shown.
   */
  shownPrototype: number | null;
}

/**
 * One prototype a sitting runs: its worktree folder and its dev server, started by the first Job
 * on a Prototype Step Skill with its purpose. A Job finishing a round of work leaves it running; a
 * later Job with the same purpose works on it again, in its folder (#105).
 */
interface PrototypeRecord {
  id: number;
  /** The Skill and purpose of the Job that started it, which name it. */
  skill: string;
  purpose: string;
  running: Prototype;
  /** Where its dev server answers, once it does. */
  url: string | null;
  session: SessionRecord;
  /**
   * Its folder, the Session's worktree that holds it and its branch, once its worktree is pushed:
   * told to each Job that works on it.
   */
  at: { path: string; worktree: string; branch: string } | null;
  /** Why its worktree could not be made, if it could not: told to each Job that works on it. */
  unmade: string | null;
  /** The pull requests merged into `main`, read as its worktree is made from it: told with `at`. */
  pulls: Promise<string>;
  /** The Job working on it now: null between rounds of work. */
  job: JobRecord | null;
  /** Running: false once the owner stopped it or left the Session. */
  live: boolean;
}

/** A Session's Spec work, kept apart from its sitting so that leaving does not lose it. */
interface SpecWork {
  /** The Spec issue is being created or rewritten now. */
  busy: boolean;
  /** The latest Spec a Job wrote that is not on GitHub yet. */
  draft: { title: string; body: string } | null;
}

interface Question extends AskedQuestion {
  id: string;
  /** The Job that asked it: only that Job may drop it. */
  owner: number;
  /** Ask order, for oldest-first within a tag. */
  seq: number;
  asked: boolean;
}

interface JobRecord {
  id: number;
  role: JobView["role"];
  skill: string | null;
  purpose: string;
  job: Job;
  status: JobView["status"];
  events: string[];
  text: string;
  /** The prototype a Job on a Prototype Step Skill works on. */
  prototype?: {
    of: PrototypeRecord;
    /** Settles once the Job has been told where to write, or never will be. */
    told: Promise<void>;
    /**
     * Sends `text` to the Job. Its first turn (its Skill's) waits for the first of these and goes
     * with it as one turn, so the Job starts knowing where to write, or why it cannot (#109); the
     * turns sent while it waited follow.
     */
    open(text: string): void;
    /**
     * Runs `then` once the Job has no turn open: now, when its last one ends, when it has been
     * quiet for JOB_QUIET_MS (one result can end two turns), or when the Job ends.
     */
    whenIdle(then: () => void): void;
    /** The Job has ended: what waits in `whenIdle` runs now. */
    ended(): void;
  };
}

/**
 * A purpose's words alone: no case, spacing or punctuation, and each accented letter written one
 * way (NFC), however macOS hands it on. Purposes are compared by them.
 */
const purposeWords = (purpose: string) =>
  purpose
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/**
 * A prototype's own folder in its Session's worktree: its purpose's words, joined by `-`. Each
 * prototype running in a Session has a purpose of its own, so a folder of its own (#93); the same
 * purpose, started again, finds the folder it wrote in. At most 60 characters (240 bytes), under
 * the 255 bytes a folder's name may take on macOS, however long the purpose.
 */
const prototypeFolder = (purpose: string) =>
  [...purposeWords(purpose).replace(/ +/g, "-")].slice(0, 60).join("").replace(/-+$/, "");

const shortName = (skill: string) => skill.split(":").pop()!;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function createSessionEngine(adapters: SessionAdapters, playbook: Playbook): SessionEngine {
  const { clock, jobs, projects, appData, turnEvents, keys, speech, prototypes } = adapters;
  /** A Job on one of these Skills, the Playbook's Prototype Step, runs a prototype for the Web view. */
  const prototypeSkills = new Set(
    playbook.route.filter((s) => s.step === "Prototype").flatMap((s) => s.skills),
  );
  /**
   * A Job's name: the purpose it was given without its own Skill's word in front ("prototype:
   * settings screen", "Prototype the settings screen", "research for soil sensors"), which every
   * line naming the Job already says (`prototype finished "settings screen"`). Another Skill's
   * word, or one that only starts a word ("research-backed pricing"), is part of the purpose.
   */
  const jobName = (skill: string, purpose: string) => {
    const word = `(?:${escapeRegExp(skill)}|${escapeRegExp(shortName(skill))})`;
    const lead = new RegExp(`^${word}(?:\\s*[:–—]\\s*|\\s+-\\s+|\\s+(?:for|of)\\s+|\\s+)`, "iu");
    return purpose.trim().replace(lead, "").trim();
  };
  /** Whether `purpose` names this Job, with its Skill's word in front or not. */
  const isFor = (job: JobRecord, purpose: string) =>
    [purpose, job.skill === null ? purpose : jobName(job.skill, purpose)].some(
      (p) => purposeWords(p) === purposeWords(job.purpose),
    );
  const listeners = new Set<(viewModel: ViewModel) => void>();
  let questionSeq = 0;
  let jobSeq = 0;
  let prototypeSeq = 0;
  let confirmSeq = 0;
  /** Each Session's Spec work, by `sessionKey`. */
  const specWork = new Map<string, SpecWork>();
  /** The owner is mid-turn (between StartOfTurn and EndOfTurn): no routing. */
  let midTurn = false;

  turnEvents.subscribe((event) => {
    if (event.type === "StartOfTurn") midTurn = true;
    if (event.type === "EndOfTurn") midTurn = false;
  });

  const newSitting = (): Sitting => ({
    questions: [],
    notice: null,
    jobs: [],
    interviewer: null,
    conductor: null,
    interviewerSkill: playbook.interviewers[0]!,
    pinned: false,
    announcement: null,
    owed: false,
    unsaid: [],
    pulled: [],
    suggestion: null,
    suggested: false,
    playing: null,
    playingQuestion: null,
    lineup: [],
    thinking: false,
    cueing: false,
    halted: false,
    paused: null,
    first: null,
    confirms: [],
    picking: false,
    chip: null,
    prototypes: [],
    shownPrototype: null,
  });

  let settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, keyterms: [] };
  const mic = { muted: false, mode: "open" as MicState["mode"], holding: false };
  /** The agent's voice is muted: a Session runs by text. */
  let voiceMuted = false;

  // A spoken turn can run across several Flux turns: `held` is the words of those Flux
  // has ended while the hold runs, `speaking` the words of the Flux turn under way.
  let held = "";
  let speaking = "";
  let cancelHold: (() => void) | undefined;
  /** After "go ahead", or leaving a Session mid-turn, Flux's own end of that turn is ignored. */
  let forced = false;

  const liveWords = () => join(held, speaking);

  /** The apps in home's `AGENTS.md`, once per folder, sorted by name. */
  const listProjects = (): ProjectRef[] => {
    const found = new Map<string, ProjectRef>();
    for (const project of projects.apps()) if (!found.has(project.path)) found.set(project.path, project);
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  };

  let place: Place = { kind: "projects", projects: listProjects() };

  const currentProject = (): ProjectRef | undefined => ("project" in place ? place.project : undefined);

  /** The open Session the owner can talk in: open, and not Done. */
  const talking = () => (place.kind === "session" && place.record.state !== "Done" ? place : undefined);
  const micLive = () => talking() !== undefined && !mic.muted && (mic.mode === "open" || mic.holding);

  const viewModel = (): ViewModel => ({
    screen: structuredClone(screen()),
    voice: {
      settings: { ...settings, keyterms: [...settings.keyterms] },
      mic: { ...mic, live: micLive() },
      hasDeepgramKey: deepgramKey(keys) !== undefined,
      hasAzureSpeechKey: azureSpeechKey(keys) !== undefined,
      keys: { deepgram: deepgramKeyStatus(keys), azureSpeech: azureSpeechKeyStatus(keys) },
      speech: {
        muted: voiceMuted,
        speaking: place.kind === "session" && (place.sitting.playing !== null || place.sitting.cueing),
        paused: place.kind === "session" && place.sitting.paused !== null,
        working: place.kind === "session" && working(place.sitting),
      },
      status: controlsStatus(),
    },
  });

  /** The Interviewer is working on the owner's turn: it owes them a line, or a reply is coming. */
  const working = (sitting: Sitting) =>
    sitting.interviewer?.status === "running" && (sitting.owed || sitting.thinking);

  /** One line over the controls saying what is happening now, as `voice.status` describes. */
  const controlsStatus = () => {
    const open = talking();
    if (!open) return "";
    const { sitting } = open;
    const ear = mic.muted
      ? "mic muted"
      : mic.mode === "hold-to-talk" && !mic.holding
        ? "hold to talk"
        : "listening";
    const agent =
      sitting.playing !== null || sitting.cueing
        ? "agent speaking"
        : working(sitting)
          ? "agent thinking"
          : "agent quiet";
    const queued = waiting(sitting).length;
    const parts = sitting.paused
      ? ["Paused", ear, ...(queued > 0 ? [`${queued} question${queued === 1 ? "" : "s"} waiting`] : [])]
      : [ear.charAt(0).toUpperCase() + ear.slice(1), agent];
    return parts.join(" · ");
  };

  const view = (q: Question): QuestionView => ({
    id: q.id,
    spoken: q.spoken,
    tag: q.tag,
    recommended: q.recommended,
    longForm: q.longForm,
  });
  /** The questions waiting to be asked, in order: one Pause cut off first, then by tag, oldest first. */
  const waiting = (sitting: Sitting) =>
    sitting.questions
      .filter((q) => !q.asked)
      .sort(
        (a, b) =>
          Number(b === sitting.first) - Number(a === sitting.first) ||
          TAG_ORDER[a.tag] - TAG_ORDER[b.tag] ||
          a.seq - b.seq,
      );

  const screen = (): Screen => {
    switch (place.kind) {
      case "projects":
        return { kind: "projects", projects: place.projects };
      case "new-project":
      case "adopt":
        return place;
      case "project": {
        const records = appData
          .sessions(place.project.path)
          .sort((a, b) => b.startedAt - a.startedAt || Number(b.id) - Number(a.id));
        return {
          kind: "project",
          project: place.project,
          sessions: records.map(summary),
          building: records
            .filter((record) => record.state === "Building")
            .map((record) => ({ id: record.id, title: summary(record).title, rows: buildRows(record) })),
        };
      }
      case "session": {
        const { record, sitting } = place;
        return {
          kind: "session",
          project: place.project,
          session: { ...summary(record), readOnly: record.state === "Done" },
          interview: {
            entries: record.transcript,
            live: liveWords(),
            notice: sitting.notice,
            pointing: { picking: sitting.picking, chip: sitting.chip },
          },
          work: {
            questions: {
              asked: sitting.questions.filter((q) => q.asked).map(view),
              queued: waiting(sitting).map(view),
            },
            activity: sitting.jobs.map((r) => ({
              id: `job-${r.id}`,
              role: r.role,
              skill: r.skill,
              purpose: r.purpose,
              status: r.status,
              events: r.events,
              text: r.text,
            })),
            decisions: record.decisions ?? [],
            interviewer:
              sitting.jobs.length === 0 ? null : { skill: sitting.interviewerSkill, pinned: sitting.pinned },
            spec: record.spec ?? null,
            specSections: record.spec ? specSections(record.spec.title, record.spec.body) : [],
            tickets: (record.tickets ?? []).map(({ number, title, held }) => ({
              number,
              title,
              held: held ?? null,
            })),
            confirms: sitting.confirms,
            build: buildRows(record),
            devUrl: place.project.devUrl ?? null,
          },
          web: {
            prototypes: inWebView(sitting).map((p) => ({
              purpose: p.purpose,
              url: p.url!,
              shown: p === shownPrototype(sitting),
            })),
          },
        };
      }
    }
  };

  /**
   * Leaving an open Session ends its sitting: every Job it started is closed, and heard no more.
   * Words spoken in it and not yet a turn are dropped, and Flux's turn under way is ended unheard.
   */
  const go = (next: Place) => {
    if (place.kind === "session") {
      const { sitting } = place;
      hushSpeech(place.record, sitting);
      // Leaving ends the pause: the mic goes back as Play would put it; a reopened Session is never Paused.
      if (sitting.paused && !sitting.paused.micTouched) mic.muted = sitting.paused.micBefore;
      sitting.paused = null;
      for (const record of sitting.jobs)
        end(sitting, record, "stopped", "Stopped: the owner left the Session");
      for (const prototype of [...sitting.prototypes]) stopPrototype(sitting, prototype);
      // A sitting that ends with Tickets released leaves the Session Building, for the agent runner.
      if (place.record.state === "Talking" && released(place.record).length > 0) {
        place.record.state = "Building";
        appData.saveSession(place.record);
      }
      // A turn the owner was still in when they left never ends: it must not hold routing.
      midTurn = false;
      stopHold();
      if (speaking !== "" && !forced) {
        forced = true;
        turnEvents.forceEndTurn();
      }
      held = "";
      speaking = "";
    }
    place = next;
    tuneFlux();
    changed();
  };

  /** What Flux was last told: the open Project's name joins the owner's keyterms. */
  let tuned = "";
  const tuneFlux = () => {
    const name = currentProject()?.name;
    const keyterms = [...new Set([...(name ? [name] : []), ...settings.keyterms])];
    const detection = { eotThreshold: settings.eotThreshold, keyterms };
    const key = JSON.stringify(detection);
    if (key === tuned) return;
    tuned = key;
    turnEvents.configure(detection);
  };

  const changed = () => {
    for (const listener of listeners) listener(viewModel());
  };
  // Voice settings shows the keys as they are saved, even when a save failed.
  keys.onSavedChange(changed);

  const showProjects = () => go({ kind: "projects", projects: listProjects() });

  /**
   * Adds a line to the Session's transcript and keeps it in app data; an owner's turn keeps the
   * chip that went with it, if any.
   */
  const say = (
    record: SessionRecord,
    speaker: TranscriptEntry["speaker"],
    text: string,
    pick: Picked | null,
  ) => {
    const entry: TranscriptEntry = {
      id: `entry-${record.transcript.length + 1}`,
      speaker,
      text,
      at: clock.now(),
    };
    if (pick) entry.pick = pick;
    record.transcript.push(entry);
    appData.saveSession(record);
  };

  /** In pick mode, `picked` becomes the chip for the owner's next turn, and pick mode ends. */
  const takePick = (picked: Picked) => {
    const open = talking();
    if (!open?.sitting.picking) return;
    open.sitting.chip = picked;
    open.sitting.picking = false;
    changed();
  };

  /** Records an override or pin in the Session's Decisions and keeps it in app data. */
  const decide = (record: SessionRecord, text: string) => {
    const decisions: Decision[] = (record.decisions ??= []);
    decisions.push({ id: `decision-${decisions.length + 1}`, text, at: clock.now() });
    appData.saveSession(record);
  };

  /**
   * The agent says a line, asking `question` if it asks one: it joins the transcript and is
   * spoken, after any line still playing. With the voice muted, after Stop halted the turn, or
   * while Paused, it is only shown.
   */
  const utter = (record: SessionRecord, sitting: Sitting, text: string, question: Question | null) => {
    if (voiceMuted || sitting.halted || sitting.paused) return say(record, "agent", text, null);
    if (sitting.playing) return void sitting.lineup.push({ text, question });
    play(record, sitting, text, question);
  };

  const play = (record: SessionRecord, sitting: Sitting, text: string, question: Question | null) => {
    say(record, "agent", text, null);
    const entry = record.transcript[record.transcript.length - 1]!;
    sitting.playing = entry;
    sitting.playingQuestion = question;
    sitting.cueing = false;
    speech.speak(text, () => {
      if (sitting.playing !== entry) return;
      sitting.playing = null;
      sitting.playingQuestion = null;
      const next = sitting.lineup.shift();
      if (next !== undefined) play(record, sitting, next.text, next.question);
      else if (sitting.thinking) startCue(sitting);
      changed();
    });
  };

  const startCue = (sitting: Sitting) => {
    if (voiceMuted || sitting.halted || sitting.paused || sitting.playing || sitting.cueing) return;
    sitting.cueing = true;
    speech.thinkingCue();
  };

  /**
   * Stops the agent's voice at once: the line playing keeps only what was heard and is marked cut,
   * and the lines waiting after it are shown, not spoken.
   */
  const hushSpeech = (record: SessionRecord, sitting: Sitting) => {
    const entry = sitting.playing;
    if (!entry && !sitting.cueing) return;
    const heard = speech.stop();
    sitting.playing = null;
    sitting.playingQuestion = null;
    sitting.cueing = false;
    if (entry) {
      entry.text = heardPart(entry.text, heard);
      entry.cut = true;
      appData.saveSession(record);
    }
    for (const line of sitting.lineup.splice(0)) say(record, "agent", line.text, null);
  };

  const announceBefore = (record: SessionRecord, sitting: Sitting, jobId: number) => {
    if (sitting.announcement?.for !== jobId) return;
    utter(record, sitting, sitting.announcement.line, null);
    sitting.announcement = null;
  };

  /** At a gap, each finished background Job not yet announced is announced, once. */
  const sayFinished = (record: SessionRecord, sitting: Sitting) => {
    for (const line of sitting.unsaid.splice(0)) utter(record, sitting, line, null);
  };

  /** At the gap after the owner's turn, the top question is shown, once per turn. */
  const askNext = (record: SessionRecord, sitting: Sitting) => {
    const top = waiting(sitting)[0];
    // Never over the owner: a question that comes while they talk waits for their turn's end.
    // While Paused, it waits for Play.
    if (!sitting.owed || !top || midTurn || sitting.paused) return;
    sitting.owed = false;
    top.asked = true;
    if (sitting.first === top) sitting.first = null;
    announceBefore(record, sitting, top.owner);
    utter(record, sitting, top.spoken, top);
  };

  const running = (sitting: Sitting) => sitting.jobs.filter((r) => r.status === "running");

  /** Whether `purpose` names this prototype, with its Skill's word in front or not. */
  const namesPrototype = (prototype: PrototypeRecord, purpose: string) =>
    [purpose, jobName(prototype.skill, purpose)].some(
      (p) => purposeWords(p) === purposeWords(prototype.purpose),
    );
  /** The running prototype with this purpose, if there is one. */
  const prototypeRuns = (sitting: Sitting, purpose: string): PrototypeRecord | undefined =>
    sitting.prototypes.find((p) => namesPrototype(p, purpose));
  /** The running prototypes whose dev server answers, oldest first: the Web view's tabs. */
  const inWebView = (sitting: Sitting) => sitting.prototypes.filter((p) => p.url);
  /** The prototype the Web view shows: the owner's pick, or the oldest left once it stops. */
  const shownPrototype = (sitting: Sitting): PrototypeRecord | undefined => {
    const tabs = inWebView(sitting);
    return tabs.find((p) => p.id === sitting.shownPrototype) ?? tabs[0];
  };
  /** Shows the prototype with `purpose`, if the Web view has it; says whether it does. */
  const showPrototype = (sitting: Sitting, purpose: string): boolean => {
    const tab = inWebView(sitting).find((p) => namesPrototype(p, purpose));
    if (!tab) return false;
    sitting.shownPrototype = tab.id;
    changed();
    return true;
  };

  /**
   * Stops a prototype: its dev server stops and it leaves the Web view, its held Tickets wait on
   * it no more, and a Ticket confirmed from now on is not held. Only the owner's word and leaving
   * the Session stop one (#105).
   */
  const stopPrototype = (sitting: Sitting, prototype: PrototypeRecord) => {
    if (!prototype.live) return;
    prototype.live = false;
    // A Job still on it (an Interviewer's) writes to it no more: no save, no screenshot, no errors.
    // One still waiting to be told where to write starts now, told why it never will be.
    prototype.job?.prototype!.open(
      `Riffbook: the owner stopped the prototype "${prototype.purpose}", so there is no prototype for you to write.`,
    );
    prototype.job = null;
    prototype.running.stop();
    sitting.prototypes = sitting.prototypes.filter((p) => p !== prototype);
    void releaseHeld(prototype.session, (t) => namesPrototype(prototype, t.held!));
    sitting.confirms = sitting.confirms.map((c) =>
      c.prototype !== null && namesPrototype(prototype, c.prototype) ? { ...c, prototype: null } : c,
    );
  };

  /**
   * Tells a prototype's Job where to write it, once its worktree is pushed and the merged pull
   * requests are read: in its first turn, with its Skill's, which waits for it (#109). A Job
   * started on a prototype whose worktree could not be made is told why instead.
   */
  const tellWhere = (record: SessionRecord, job: JobRecord) => {
    const { of: prototype } = job.prototype!;
    const { at, unmade } = prototype;
    if (job.status !== "running" || prototype.job !== job) return;
    if (!at) {
      // Never sooner than a microtask, so the `/<skill>` turn its starter sends at once waits for it.
      if (unmade !== null) job.prototype!.told = Promise.resolve().then(() => tellError(job, unmade));
      return;
    }
    const say = (pulls: string) => {
      if (job.status !== "running" || prototype.job !== job) return;
      job.prototype!.open(
        `Riffbook: write the prototype in ${at.path}, its own folder in the Session's worktree ${at.worktree}, on branch ${at.branch}: ` +
          "only that folder is yours to write in. Riffbook made it and started it from its prototype template, so your work is all there: " +
          "never search the home folder or anywhere outside that worktree for it. " +
          "You cannot run commands there, so only write its files; Riffbook commits and pushes them at the end of each of your turns. " +
          "Once it runs, your screenshot tool shows it as the Web view does.\n\n" +
          "The branch started from `main` as it was fetched when Riffbook first made it. Merges that land while you work are not pulled in until the owner says to. " +
          'When they say "pull in main", Riffbook pulls it in, not you, and tells you how it went in a message starting "Riffbook:": never tell the owner to pull it in or run git themselves.\n\n' +
          `${specContext(record)}\n\n${pulls}`,
      );
    };
    // Never sooner than a microtask, so the `/<skill>` turn its starter sends at once waits for it.
    job.prototype!.told = prototype.pulls.then(say);
  };

  /** Tells a prototype's Job, if it still works on it, of an error to fix. */
  const tellError = (job: JobRecord, message: string) => {
    if (job.status !== "running" || job.prototype!.of.job !== job) return;
    job.prototype!.open(`Your prototype reports an error; fix it:\n${message}`);
  };

  /**
   * Starts a prototype for the first Job with its purpose: its worktree folder and dev server.
   * What the runner says goes to the Job working on it then, if any.
   */
  const startPrototype = (
    record: SessionRecord,
    sitting: Sitting,
    skill: string,
    purpose: string,
  ): PrototypeRecord => {
    // Read while the worktree is made from `main`, to tell its Jobs what has shipped there.
    const pulls = mergedPulls(record);
    // In the sitting before the runner starts it, so a `ready` that comes during `start` is kept.
    const prototype = {
      id: ++prototypeSeq,
      skill,
      purpose,
      url: null,
      session: record,
      at: null,
      unmade: null,
      pulls,
      job: null,
      live: true,
    } as PrototypeRecord;
    sitting.prototypes.push(prototype);
    prototype.running = prototypes.start(
      { purpose, projectPath: record.projectPath, sessionId: record.id, folder: prototypeFolder(purpose) },
      {
        folder(path, branch, worktree) {
          if (!prototype.live) return;
          pushedPrototype(record, branch);
          prototype.at = { path, worktree, branch };
          if (prototype.job) tellWhere(record, prototype.job);
        },
        ready(at) {
          if (!prototype.live) return;
          // The first prototype to answer is shown; a later one never takes its place by itself.
          if (!shownPrototype(sitting)) sitting.shownPrototype = prototype.id;
          prototype.url = at;
          changed();
        },
        error(message) {
          // Told to the Job working on it, after it is told where to write: in its first turn when
          // its worktree could not be made, so it never starts out searching for one.
          if (!prototype.live) return;
          // Only its worktree fails before it is pushed: kept for a Job started on it later.
          if (!prototype.at) prototype.unmade = message;
          const job = prototype.job;
          if (!job) return;
          void job.prototype!.told.then(() => tellError(job, message));
        },
        pick(element) {
          // Only the prototype the open Session's Web view shows is told pick mode is on.
          if (!prototype.live || talking()?.sitting !== sitting || shownPrototype(sitting) !== prototype)
            return;
          takePick({ kind: "prototype", purpose, ...element });
        },
      },
    );
    return prototype;
  };

  /** Ends a Job: closes it and drops its questions. Its prototype runs on (#105). */
  const end = (
    sitting: Sitting,
    job: JobRecord,
    status: "finished" | "stopped" | "failed",
    event: string,
  ) => {
    if (job.status !== "running") return;
    job.status = status;
    job.events.push(event);
    job.job.close();
    if (job.prototype) {
      // What the Job wrote before it stopped lands on the branch too.
      savePrototype(job);
      // A "pull in main" that waited on its turns runs now, after that save.
      job.prototype.ended();
      if (job.prototype.of.job === job) job.prototype.of.job = null;
    }
    const unheard = sitting.questions.some(
      (q) => q.id === sitting.suggestion && q.owner === job.id && !q.asked,
    );
    sitting.questions = sitting.questions.filter((q) => q.owner !== job.id);
    if (job === sitting.interviewer) {
      sitting.interviewer = null;
      sitting.thinking = false;
      if (sitting.cueing) {
        sitting.cueing = false;
        speech.stop();
      }
    }
    if (job === sitting.conductor) sitting.conductor = null;
    if (sitting.announcement?.for === job.id) sitting.announcement = null;
    if (!sitting.questions.some((q) => q.id === sitting.suggestion)) {
      // A suggestion the owner never heard does not use up the pin's one suggestion.
      if (unheard) sitting.suggested = false;
      sitting.suggestion = null;
    }
  };

  /** Withdraws the Conductor's suggestion to switch, asked or not: the pin it was about is gone. */
  const withdrawSuggestion = (sitting: Sitting) => {
    sitting.questions = sitting.questions.filter((q) => q.id !== sitting.suggestion);
    sitting.suggestion = null;
  };

  const failureText = (failure: JobFailure) =>
    failure.kind === "not-logged-in" ? "no Claude login" : failure.message;

  const startJob = (
    record: SessionRecord,
    sitting: Sitting,
    role: "interviewer" | "background",
    skill: string,
    purpose: string,
  ): JobRecord => {
    const id = ++jobSeq;
    const job = {} as JobRecord;
    const live = () => job.status === "running";
    // The turns sent to the Job that have not ended yet, and what waits until none is open. The
    // Agent SDK folds a turn sent while another runs into that one, ending both with one result,
    // so the count can stay above 0 with no turn open: what waits also runs once the Job has been
    // quiet (no turn sent or ended, nothing from it: no text, no tool call) for JOB_QUIET_MS, and
    // the count starts again from 0. A Job that ends runs what waits at once: it writes no more.
    let turnsOpen = 0;
    const afterTurns: (() => void)[] = [];
    let lastActive = clock.now();
    let cancelQuiet: (() => void) | null = null;
    const markActive = () => {
      lastActive = clock.now();
    };
    const runAfterTurns = () => {
      cancelQuiet?.();
      cancelQuiet = null;
      for (const then of afterTurns.splice(0)) then();
    };
    const awaitQuiet = () => {
      if (cancelQuiet) return;
      cancelQuiet = clock.setTimeout(
        () => {
          cancelQuiet = null;
          if (afterTurns.length === 0) return;
          if (clock.now() - lastActive < JOB_QUIET_MS) return awaitQuiet();
          turnsOpen = 0;
          runAfterTurns();
        },
        Math.max(0, lastActive + JOB_QUIET_MS - clock.now()),
      );
    };
    const calls: JobCalls = {
      ask(question) {
        const asked: Question = {
          ...question,
          id: `q${++questionSeq}`,
          owner: id,
          seq: questionSeq,
          asked: false,
        };
        if (!live()) return { id: asked.id };
        sitting.questions.push(asked);
        askNext(record, sitting);
        changed();
        return { id: asked.id };
      },
      drop(questionId) {
        const question = sitting.questions.find((q) => q.id === questionId && q.owner === id);
        if (!live() || !question)
          return { ok: false, error: `${questionId} is not one of your open questions.` };
        sitting.questions = sitting.questions.filter((q) => q !== question);
        changed();
        return { ok: true };
      },
      thinking() {
        if (!live() || job !== sitting.interviewer) return;
        sitting.thinking = true;
        startCue(sitting);
        changed();
      },
      reply(spoken) {
        if (!live() || job !== sitting.interviewer) return;
        sitting.owed = false;
        sitting.thinking = false;
        if (sitting.cueing) {
          sitting.cueing = false;
          speech.stop();
        }
        announceBefore(record, sitting, id);
        utter(record, sitting, spoken, null);
        changed();
      },
      text(delta) {
        if (!live()) return;
        markActive();
        job.text += delta;
        changed();
      },
      working() {
        markActive();
      },
      changedCourse(why) {
        if (!live()) return;
        job.events.push(`Changed course: ${why}`);
        changed();
      },
      finished(spoken) {
        if (!live() || role !== "background") return;
        end(sitting, job, "finished", `Finished: ${spoken}`);
        sitting.unsaid.push(`${shortName(skill)} finished "${purpose}": ${spoken}`);
        // The gap after the owner's turn is still open, and they have not started talking again:
        // announce it there.
        if (sitting.owed && !midTurn && liveWords() === "") sayFinished(record, sitting);
        changed();
      },
      writeSpec({ title, body }) {
        if (!live()) return { ok: false, error: "This Job has stopped." };
        return writeSpec(record, sitting, title, body);
      },
      fileTicket({ title, body, prototype }) {
        if (!live()) return { ok: false, error: "This Job has stopped." };
        if (!filedSpec(record))
          return {
            ok: false,
            error:
              "There is no Spec yet: write it with the spec tool, and file Tickets once the owner has confirmed it.",
          };
        const ticket = { title: oneLine(title), body: body.trim() };
        if (ticket.title === "" || ticket.body === "")
          return { ok: false, error: "A Ticket needs a title and a body." };
        const named = prototype?.trim() || null;
        const prototypesNow = sitting.prototypes;
        const area = named === null ? null : prototypeRuns(sitting, named);
        if (area === undefined) {
          const list = prototypesNow.map((r) => `"${r.purpose}"`).join(", ") || "none";
          return {
            ok: false,
            error: `No prototype for "${named}" is running. Running prototypes: ${list}. Give one of them, or null when the Ticket is in none of their areas.`,
          };
        }
        sitting.confirms.push({
          id: `confirm-${++confirmSeq}`,
          kind: "ticket",
          ...ticket,
          prototype: area?.purpose ?? null,
        });
        changed();
        return { ok: true };
      },
      turnEnded() {
        if (turnsOpen > 0) turnsOpen--;
        markActive();
        if (!live() || !job.prototype) return;
        savePrototype(job);
        // After the save, in the same worktree queue, so the pull sees what this turn wrote.
        if (turnsOpen === 0) runAfterTurns();
      },
      async screenshot() {
        if (!job.prototype)
          return { ok: false, error: "Only a prototype's Job can take a screenshot of it." };
        if (!live() || !job.prototype.of.live || job.prototype.of.url === null)
          return {
            ok: false,
            error:
              "No prototype is running in the Web view yet, so there is nothing to take a screenshot of.",
          };
        try {
          return { ok: true, png: await job.prototype.of.running.screenshot() };
        } catch (error) {
          return { ok: false, error: `Could not take a screenshot of the prototype: ${errorText(error)}` };
        }
      },
      failed(failure) {
        if (!live()) return;
        const wasInterviewer = job === sitting.interviewer;
        end(sitting, job, "failed", `Failed: ${failureText(failure)}`);
        if (wasInterviewer)
          sitting.notice =
            failure.kind === "not-logged-in"
              ? NOT_LOGGED_IN
              : `The Interviewer stopped: ${failure.message}. Send a turn to start it again.`;
        changed();
      },
    };
    const begun = jobs.start(
      {
        skill,
        purpose,
        interviewer: role === "interviewer",
        skills: [...playbook.skills],
        writesPrototypeOf: prototypeSkills.has(skill)
          ? { projectPath: record.projectPath, sessionId: record.id, folder: prototypeFolder(purpose) }
          : null,
      },
      calls,
    );
    // Each turn sent is counted, so that what must not run while the Job writes waits for it.
    const send = (text: string) => {
      turnsOpen++;
      markActive();
      begun.sendTurn(text);
    };
    // A prototype Job's turns wait until it can be told where to write, then go with that (#109).
    let held: string[] | null = prototypeSkills.has(skill) ? [] : null;
    const open = (text: string) => {
      if (!held) return send(text);
      const [first, ...rest] = held;
      held = null;
      send(first === undefined ? text : `${first}\n\n${text}`);
      for (const turn of rest) send(turn);
    };
    const started: Job = {
      sendTurn(text) {
        if (held) held.push(text);
        else send(text);
      },
      sendLiveWords: (text) => begun.sendLiveWords(text),
      interrupt: () => begun.interrupt(),
      close: () => begun.close(),
    };
    Object.assign(job, {
      id,
      role,
      skill,
      purpose,
      job: started,
      status: "running",
      events: ["Started"],
      text: "",
    });
    if (prototypeSkills.has(skill)) {
      // The same purpose, started again, works on the prototype already running for it (#105).
      const prototype =
        sitting.prototypes.find((p) => prototypeFolder(p.purpose) === prototypeFolder(purpose)) ??
        startPrototype(record, sitting, skill, purpose);
      prototype.job = job;
      job.prototype = {
        of: prototype,
        told: Promise.resolve(),
        open,
        whenIdle(then) {
          if (turnsOpen === 0 || !live()) return then();
          afterTurns.push(then);
          awaitQuiet();
        },
        ended: runAfterTurns,
      };
      tellWhere(record, job);
    }
    sitting.jobs.push(job);
    if (role === "interviewer") sitting.interviewer = job;
    if (!record.jobs.includes(purpose)) {
      record.jobs.push(purpose);
      appData.saveSession(record);
    }
    return job;
  };

  /** What the Conductor is told with each owner turn: where the Session stands. */
  const standing = (sitting: Sitting) => {
    const background = running(sitting).filter((r) => r.role === "background");
    return [
      `Interviewer: ${sitting.interviewerSkill}${sitting.pinned ? " (pinned by the owner)" : ""}`,
      background.length === 0
        ? "Background Jobs: none"
        : `Background Jobs: ${background.map((r) => `${r.skill} for "${r.purpose}"`).join("; ")}`,
      ...(inWebView(sitting).length > 0
        ? [
            `Web view: ${inWebView(sitting)
              .map((p) => `"${p.purpose}"${p === shownPrototype(sitting) ? " (shown)" : ""}`)
              .join("; ")}`,
          ]
        : []),
      ...(sitting.suggestion
        ? [
            `Your suggestion to the owner: ${sitting.questions.find((q) => q.id === sitting.suggestion)!.spoken}`,
          ]
        : []),
    ].join("\n");
  };

  /**
   * What the Interviewer `self` is told of the Session's running prototypes with the owner's turn,
   * after a blank line, so it never claims to build one or to lack a folder (#109): each but its
   * own, if it is a prototype Interviewer, with whether its page is up and whether a Job works on
   * it now. Empty while none runs: the voice contract says the same of any prototype asked for.
   */
  const prototypesNote = (sitting: Sitting, self: JobRecord): string => {
    const others = sitting.prototypes.filter((p) => p.job !== self);
    if (others.length === 0) return "";
    const own = self.prototype !== undefined;
    const state = (p: PrototypeRecord) => {
      const page = p.unmade
        ? "its worktree could not be made, so it has no page"
        : !p.url
          ? "its page is not up yet"
          : p === shownPrototype(sitting)
            ? "its page shows in the Web view"
            : "its page is in the Web view, not shown";
      const job =
        p.job?.status === "running"
          ? `a ${shortName(p.job.skill!)} Job is building it now`
          : "no Job works on it now; it runs on until the owner stops it";
      return `- "${p.purpose}": ${page}; ${job}.`;
    };
    return [
      "\n",
      `(Riffbook: the ${own ? "other " : ""}prototypes running in this Session, each built by a Job of its own, not by you:`,
      ...others.map(state),
      ...(own
        ? []
        : [
            "You have no prototype folder and need none: never say you build a prototype, or that you lack a folder to build one in.",
          ]),
      "When the owner asks for work on one, Riffbook starts or restarts its Job; you go on with the interview.)",
    ].join("\n");
  };

  /** "How's it going?": where the Interviewer and every background Job of this sitting stand. */
  const statusLine = (sitting: Sitting) => {
    const background = sitting.jobs.filter((r) => r.role === "background");
    const list = (status: JobRecord["status"]) =>
      background
        .filter((r) => r.status === status)
        .map((r) => `${shortName(r.skill!)} for "${r.purpose}"`)
        .join("; ");
    const running = list("running");
    const finished = list("finished");
    return [
      sitting.interviewer
        ? `${shortName(sitting.interviewerSkill)} is interviewing you${sitting.pinned ? ", pinned" : ""}.`
        : "No Interviewer is running.",
      running ? `Running: ${running}.` : "Nothing is running in the background.",
      ...(finished ? [`Finished: ${finished}.`] : []),
    ].join(" ");
  };

  const transcript = (record: SessionRecord) => record.transcript.map(transcriptLine).join("\n");

  const sessionKey = (record: SessionRecord) => `${record.projectPath}\n${record.id}`;
  const workFor = (record: SessionRecord): SpecWork => {
    const key = sessionKey(record);
    let work = specWork.get(key);
    if (!work) specWork.set(key, (work = { busy: false, draft: null }));
    return work;
  };

  /**
   * The Session's record as it stands now. A call to GitHub can end after the owner left the
   * Session, or reopened it as a fresh record: what it learned goes on the one in use.
   */
  const current = (record: SessionRecord): SessionRecord => {
    if (place.kind === "session" && sessionKey(place.record) === sessionKey(record)) return place.record;
    return appData.sessions(record.projectPath).find((r) => r.id === record.id) ?? record;
  };
  const filedSpec = (record: SessionRecord): FiledSpec | undefined => current(record).spec;
  const openSitting = (record: SessionRecord) =>
    place.kind === "session" && sessionKey(place.record) === sessionKey(record) ? place.sitting : undefined;

  /** Something went wrong with GitHub: the Interview pane says so, if the Session is open. */
  const report = (record: SessionRecord, why: string) => {
    const sitting = openSitting(record);
    if (sitting) sitting.notice = why;
    changed();
  };

  /** A Job wrote the Spec: put its creation on screen, or rewrite the filed one. */
  const writeSpec = (record: SessionRecord, sitting: Sitting, title: string, body: string): RouteResult => {
    const spec = { title: oneLine(title), body: body.trim() };
    if (spec.title === "" || spec.body === "")
      return { ok: false, error: "A Spec needs a title and a body." };
    const work = workFor(record);
    if (filedSpec(record) || work.busy) {
      work.draft = spec;
      void pushSpec(record);
      return { ok: true };
    }
    const waiting = sitting.confirms.find((c) => c.kind === "spec");
    if (waiting) Object.assign(waiting, spec);
    else sitting.confirms.push({ id: `confirm-${++confirmSeq}`, kind: "spec", ...spec, prototype: null });
    changed();
    return { ok: true };
  };

  /** Rewrites the filed Spec with the latest draft, one call at a time, each with its update comment. */
  const pushSpec = async (record: SessionRecord) => {
    const work = workFor(record);
    const filed = filedSpec(record);
    const draft = work.draft;
    if (work.busy || !filed || !draft) return;
    work.draft = null;
    if (draft.title === filed.title && draft.body === filed.body) return;
    work.busy = true;
    try {
      await adapters.issues.editIssue(record.projectPath, filed.number, draft);
    } catch (error) {
      report(record, `Could not update the Spec (#${filed.number}): ${errorText(error)}`);
      work.busy = false;
      await pushSpec(record);
      return;
    }
    try {
      const now = current(record);
      now.spec = { number: filed.number, ...draft };
      appData.saveSession(now);
      changed();
      await adapters.issues.comment(
        record.projectPath,
        filed.number,
        `Updated from Session ${day(clock.now())}.`,
      );
    } catch (error) {
      report(record, `Updated the Spec (#${filed.number}), but could not comment on it: ${errorText(error)}`);
    } finally {
      work.busy = false;
    }
    await pushSpec(record);
  };

  const createSpec = async (record: SessionRecord, spec: { title: string; body: string }) => {
    const work = workFor(record);
    if (filedSpec(record) || work.busy) return;
    work.busy = true;
    try {
      const { number } = await adapters.issues.createIssue(record.projectPath, { ...spec, labels: [] });
      const now = current(record);
      now.spec = { number, ...spec };
      appData.saveSession(now);
      changed();
      void linkPrototype(record);
    } catch (error) {
      // Nothing was made: the confirm comes back, for the owner to try again, showing the latest
      // Spec a Job wrote, so that an older draft never lands on the Spec once it is created.
      const latest = work.draft ?? spec;
      work.draft = null;
      const sitting = openSitting(record);
      if (sitting && !sitting.confirms.some((c) => c.kind === "spec"))
        sitting.confirms.unshift({ id: `confirm-${++confirmSeq}`, kind: "spec", ...latest, prototype: null });
      report(record, `Could not create the Spec: ${errorText(error)}`);
    } finally {
      work.busy = false;
    }
    await pushSpec(record);
  };

  /**
   * Commits and pushes what a prototype Job has written, so its Session's branch holds it; a
   * failure is told in the Job's Activity.
   */
  const savePrototype = (job: JobRecord) => {
    if (!job.prototype?.of.live) return;
    job.prototype.of.running.save().catch((error: unknown) => {
      job.events.push(`Could not push the prototype: ${errorText(error)}`);
      changed();
    });
  };

  /** The Session's Spec, as a prototype's Job is told it. */
  const specContext = (record: SessionRecord): string => {
    const spec = filedSpec(record);
    return spec ? `The Spec, #${spec.number}: ${spec.title}\n\n${spec.body}` : "The Session has no Spec yet.";
  };

  /** The pull requests merged into the Project's `main`, as a prototype's Job is told them. */
  const mergedPulls = (record: SessionRecord): Promise<string> =>
    adapters.issues.mergedPulls(record.projectPath).then(
      (pulls) =>
        pulls.length === 0
          ? "No pull requests are merged into `main` yet."
          : [
              `The pull requests merged into \`main\`, newest first${pulls.length === MERGED_PULLS ? ` (the last ${MERGED_PULLS})` : ""}:`,
              ...pulls.map((p) => `- #${p.number} ${oneLine(p.title)} (${p.url})`),
            ].join("\n"),
      (error: unknown) =>
        `Riffbook could not read the pull requests merged into \`main\`: ${errorText(error)}`,
    );

  /**
   * "Pull in main": the Session's prototype branch is rebased onto `main` and pushed, for each of
   * its running `prototypes`. The Job working on each (if any, and still running) is told how it
   * went: the commits it brought in, with what is merged now, that `main` had nothing new, or why
   * it failed. The owner hears how it went as soon as it is done, unless they are talking then.
   */
  const pullInMain = (record: SessionRecord, sitting: Sitting, prototypes: PrototypeRecord[]) => {
    const jobs = prototypes.flatMap((p) => (p.job ? [p.job] : []));
    for (const job of jobs) job.events.push("Pulling in main");
    changed();
    // Not while any of their Jobs writes: the owner's words that asked for it are a turn of each
    // Job's too, and a rebase takes the worktree away while it replays the branch. The Session's
    // prototypes share that worktree, so one's rebase replays the others' folders too (#93).
    whenAllIdle(jobs, () => {
      for (const prototype of prototypes) void pullInMainNow(record, sitting, prototype);
    });
  };

  /**
   * Runs `then` once every one of `jobs` is idle at the same moment: a Job that went idle early
   * and began another turn while the others finished is waited for again.
   */
  const whenAllIdle = (jobs: JobRecord[], then: () => void) => {
    const from = (index: number, waited: boolean): void => {
      if (index === jobs.length) return waited ? from(0, false) : then();
      let now = true;
      let idle = false;
      jobs[index]!.prototype!.whenIdle(() => {
        idle = true;
        if (!now) from(index + 1, true);
      });
      now = false;
      if (idle) from(index + 1, waited);
    };
    from(0, false);
  };

  const pullInMainNow = async (record: SessionRecord, sitting: Sitting, prototype: PrototypeRecord) => {
    let outcome: string;
    let told: string;
    // The Job working on it as the pull began: its Activity says how it went.
    const events = prototype.job?.events ?? [];
    try {
      const brought = await prototype.running.pullInMain();
      if (brought.length === 0) {
        events.push("Nothing new on main");
        outcome = `"${prototype.purpose}" already has everything on main, so there was nothing to pull in.`;
        told =
          "Riffbook: the owner asked to pull in `main`, and your prototype's branch already had everything on it, so nothing changed. " +
          "Riffbook has told the owner; do not tell them to pull it in themselves.";
      } else {
        events.push("Pulled in main");
        outcome = `Pulled main into "${prototype.purpose}".`;
        const pulls = await mergedPulls(record);
        told =
          "Riffbook: the owner pulled in `main`: your prototype's branch is rebased onto `main` as it was just fetched, " +
          "so files outside your prototype folder may have changed. The commits it brought in, newest first:\n" +
          `${brought.map((subject) => `- ${oneLine(subject)}`).join("\n")}\n\n${specContext(record)}\n\n${pulls}`;
      }
    } catch (error) {
      events.push(`Could not pull in main: ${errorText(error)}`);
      outcome = `Could not pull main into "${prototype.purpose}": ${errorText(error)}`;
      told =
        "Riffbook: the owner asked to pull in `main`, and Riffbook could not, so your prototype's branch is as it was. " +
        `Riffbook has told the owner; do not tell them to pull it in themselves. Why: ${errorText(error)}`;
    }
    // The Job working on it now, which may have started while the pull ran.
    if (prototype.job?.status === "running") prototype.job.job.sendTurn(told);
    if (openSitting(record) === sitting) {
      // The owner asked for it and is waiting on it: said now, not held for the gap after their
      // next turn (by then a later "pull in main" would seem to answer with this one's outcome).
      sitting.pulled.push(outcome);
      sayPulled(record, sitting);
    }
    changed();
  };

  /**
   * Each "pull in main" outcome not yet said, said as soon as the owner is quiet: at once, or as
   * their turn ends, with words or without.
   */
  const sayPulled = (record: SessionRecord, sitting: Sitting) => {
    if (midTurn || liveWords() !== "") return;
    for (const line of sitting.pulled.splice(0)) utter(record, sitting, line, null);
  };

  /** The prototype's worktree is pushed on `branch`: kept in the record, and linked from the Spec. */
  const pushedPrototype = (record: SessionRecord, branch: string) => {
    const now = current(record);
    if (now.prototype?.branch !== branch) {
      now.prototype = { branch };
      appData.saveSession(now);
    }
    void linkPrototype(record);
  };

  /** The Sessions whose prototype branch is being linked from the Spec now, by `sessionKey`. */
  const linking = new Set<string>();

  /**
   * Comments a link to the prototype's branch on the Spec, once both are there: never twice, and
   * tried again, when it fails, the next time either comes or the Session is opened.
   */
  const linkPrototype = async (record: SessionRecord) => {
    const key = sessionKey(record);
    const { spec, prototype } = current(record);
    if (!spec || !prototype || prototype.linked || linking.has(key)) return;
    const { branch } = prototype;
    linking.add(key);
    try {
      const url = await adapters.issues.branchUrl(record.projectPath, branch);
      await adapters.issues.comment(
        record.projectPath,
        spec.number,
        `Prototype: [\`${branch}\`](${url}), its branch, pushed with no pull request. It is never merged.`,
      );
      const now = current(record);
      if (now.prototype?.branch === branch) {
        now.prototype.linked = true;
        appData.saveSession(now);
      }
    } catch (error) {
      report(
        record,
        `Could not link the prototype's branch ${branch} from the Spec (#${spec.number}): ${errorText(error)}`,
      );
    } finally {
      linking.delete(key);
    }
  };

  /**
   * Files a Ticket under the Spec, then releases it; announced at the next gap. A Ticket in the
   * area of a prototype still running in the open sitting is held instead: filed without
   * `ready-for-agent` until that prototype stops or the owner releases it.
   */
  const fileTicket = async (
    record: SessionRecord,
    ticket: { title: string; body: string },
    area: string | null,
  ) => {
    const spec = filedSpec(record);
    if (!spec) return;
    const { projectPath } = record;
    let number: number;
    try {
      ({ number } = await adapters.issues.createIssue(projectPath, { ...ticket, labels: [] }));
    } catch (error) {
      // Nothing was made: the confirm comes back, for the owner to try again.
      const sitting = openSitting(record);
      sitting?.confirms.push({
        id: `confirm-${++confirmSeq}`,
        kind: "ticket",
        ...ticket,
        prototype: area !== null && prototypeRuns(sitting, area) ? area : null,
      });
      report(record, `Could not file the Ticket "${ticket.title}": ${errorText(error)}`);
      return;
    }
    // Made on GitHub: kept in the record whether or not it can be released, so that the Spec tab
    // never loses track of it. A Ticket already made is never offered twice.
    const keep = (as: { released: true } | { held: string } | null) => {
      const now = current(record);
      (now.tickets ??= []).push({ number, title: ticket.title, ...as });
      // Released after the owner left the sitting: that sitting ended with a Ticket released.
      if (as && "released" in as && !openSitting(record) && now.state === "Talking") now.state = "Building";
      appData.saveSession(now);
      return now;
    };
    let held: PrototypeRecord | undefined;
    try {
      await adapters.issues.addSubIssue(projectPath, spec.number, number);
      const sitting = openSitting(record);
      held = area === null || !sitting ? undefined : prototypeRuns(sitting, area);
      if (!held) await adapters.issues.addLabels(projectPath, number, [READY_FOR_AGENT]);
    } catch (error) {
      keep(null);
      report(record, `Could not file the Ticket #${number} (${ticket.title}): ${errorText(error)}`);
      return;
    }
    const now = keep(held ? { held: held.purpose } : { released: true });
    announce(
      now,
      held
        ? `Filed Ticket ${number}: ${ticket.title}, held while the prototype for "${held.purpose}" runs.`
        : `Filed Ticket ${number}: ${ticket.title}.`,
    );
  };

  /** A Ticket's news, said at the gap after the owner's turn when the Session is open. */
  const announce = (record: SessionRecord, line: string) => {
    const sitting = openSitting(record);
    if (sitting) {
      sitting.unsaid.push(line);
      if (sitting.owed && !midTurn && liveWords() === "") sayFinished(record, sitting);
    }
    changed();
  };

  /** Held Tickets being released now, by `sessionKey` and number: each is labelled once. */
  const releasing = new Set<string>();

  /**
   * Releases the Session's held Tickets that `which` picks: each gets `ready-for-agent` and is
   * then followed in the Build tab. One GitHub refuses stays held, and the Interview pane says why.
   */
  const releaseHeld = async (record: SessionRecord, which: (ticket: FiledTicket) => boolean) => {
    const picked = (current(record).tickets ?? []).filter(
      (t) => t.held !== undefined && which(t) && !releasing.has(`${sessionKey(record)}#${t.number}`),
    );
    await Promise.all(
      picked.map(async ({ number, title }) => {
        const key = `${sessionKey(record)}#${number}`;
        releasing.add(key);
        try {
          await adapters.issues.addLabels(record.projectPath, number, [READY_FOR_AGENT]);
        } catch (error) {
          report(record, `Could not release the Ticket #${number} (${title}): ${errorText(error)}`);
          return;
        } finally {
          releasing.delete(key);
        }
        const now = current(record);
        const ticket = now.tickets?.find((t) => t.number === number);
        if (!ticket) return;
        delete ticket.held;
        ticket.released = true;
        // Released after the owner left the sitting: that sitting ended with a Ticket released.
        if (!openSitting(record) && now.state === "Talking") now.state = "Building";
        appData.saveSession(now);
        announce(now, `Released Ticket ${number}: ${title}.`);
      }),
    );
  };

  const routing = (): string | null => (midTurn ? MID_TURN : null);

  /** Reads one Session's released Tickets from GitHub; a Ticket that cannot be read keeps its last state. */
  const readTickets = async (record: SessionRecord, project: ProjectRef, notices: BuildNotice[]) => {
    const read = await Promise.all(
      released(record).map(async (ticket) => {
        try {
          return {
            number: ticket.number,
            build: toBuild(await adapters.issues.readIssue(record.projectPath, ticket.number)),
          };
        } catch {
          return undefined;
        }
      }),
    );
    const now = current(record);
    const allMerged = () => released(now).every((t) => t.build?.state === "merged");
    const mergedBefore = allMerged();
    for (const found of read) {
      const ticket = found && now.tickets?.find((t) => t.number === found.number);
      if (!ticket) continue;
      const news = NEWS[found.build.state];
      if (news && ticket.build?.state !== found.build.state)
        notices.push({ title: `Ticket ${ticket.number} ${news}`, body: `${project.name}: ${ticket.title}` });
      ticket.build = found.build;
    }
    // Every row coming to say merged is news once, whether or not the Spec can be closed yet.
    if (now.spec && !mergedBefore && allMerged())
      notices.push({ title: `${now.spec.title} is built`, body: `${project.name}: every Ticket has merged` });
    appData.saveSession(now);
    return now;
  };

  /** Every Ticket built: the Spec gets its summary, once, and is closed; then the Session is Done. */
  const finishBuild = async (record: SessionRecord) => {
    const spec = record.spec;
    // The owner may have reopened it while GitHub was read: a Session being talked in is not closed.
    if (!spec || current(record).state !== "Building") return;
    try {
      if (!spec.summarized) {
        const lines = released(record).map(
          (t) => `- #${t.number} ${t.title}${t.build?.pullUrl ? `: ${t.build.pullUrl}` : ""}`,
        );
        await adapters.issues.comment(
          record.projectPath,
          spec.number,
          [`Built from Session ${day(record.startedAt)}:`, "", ...lines].join("\n"),
        );
        const now = current(record);
        if (now.spec) now.spec.summarized = true;
        appData.saveSession(now);
      }
      await adapters.issues.closeIssue(record.projectPath, spec.number);
    } catch {
      // Still Building: the next check tries again.
      return;
    }
    const now = current(record);
    if (now.state !== "Building") return;
    now.state = "Done";
    appData.saveSession(now);
  };

  let checking: Promise<BuildCheck> | undefined;
  const checkBuild = async (): Promise<BuildCheck> => {
    const open = place.kind === "session" ? place.record : undefined;
    const sessions = () =>
      listProjects()
        .flatMap((project) => appData.sessions(project.path).map((record) => ({ project, record })))
        .map((it) => (open && sessionKey(open) === sessionKey(it.record) ? { ...it, record: open } : it));
    // A held Ticket whose prototype no longer runs (Riffbook quit while it ran, or GitHub refused
    // its label when its Job stopped) is released now; one GitHub refuses again waits for the next check.
    const stranded = (record: SessionRecord) => {
      const sitting = openSitting(record);
      return (t: FiledTicket) => t.held !== undefined && !(sitting && prototypeRuns(sitting, t.held));
    };
    const strandedIn = () =>
      sessions().filter(({ record }) => (current(record).tickets ?? []).some(stranded(record)));
    await Promise.all(strandedIn().map(({ record }) => releaseHeld(record, stranded(record))));
    const followed = sessions().filter(
      ({ record }) => record.state !== "Done" && released(record).length > 0,
    );
    const notices: BuildNotice[] = [];
    const after = await Promise.all(
      followed.map(async ({ project, record }) => {
        // Each Session's notices in its own list, so that they keep its Tickets' order.
        const own: BuildNotice[] = [];
        const now = await readTickets(record, project, own);
        const built = released(now).every((t) => t.build?.completed);
        if (now.state === "Building" && built) await finishBuild(now);
        const left = current(now);
        // Checked again while it is Building, or while any of its Tickets is still open.
        return { following: left.state === "Building" || (left.state !== "Done" && !built), own };
      }),
    );
    for (const { own } of after) notices.push(...own);
    changed();
    return {
      building: after.some(({ following }) => following) || strandedIn().length > 0,
      notices,
    };
  };

  /**
   * Closes the Interviewer and opens `skill` as the new one. Its line and first question are owed
   * to the owner at once, even if the old Interviewer already asked after the last turn. Restarting
   * the same Skill after it stopped is no switch: only its first question is owed, never the line.
   */
  const switchTo = (record: SessionRecord, sitting: Sitting, skill: string, line: string) => {
    withdrawSuggestion(sitting);
    const before = sitting.interviewer;
    if (before) end(sitting, before, "stopped", `Stopped: the Interviewer is now ${shortName(skill)}`);
    // Restarting the same Skill after it stopped is no switch: the Conductor's line is not said.
    const switched = skill !== sitting.interviewerSkill;
    sitting.interviewerSkill = skill;
    sitting.notice = null;
    sitting.owed = true;
    const started = startJob(record, sitting, "interviewer", skill, INTERVIEWER_PURPOSE);
    sitting.announcement = switched ? { line, for: started.id } : null;
    started.job.sendTurn(
      `/${skill} The conversation so far:\n${transcript(record)}${prototypesNote(sitting, started)}`,
    );
  };

  const conductorCalls = (record: SessionRecord, sitting: Sitting, self: JobRecord): ConductorCalls => {
    const live = () => self.status === "running";
    const gone: RouteResult = { ok: false, error: "This Conductor has stopped." };
    const done = (): RouteResult => {
      changed();
      return { ok: true };
    };
    return {
      startJob({ skill, purpose, byOwner }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (!playbook.skills.includes(skill))
          return { ok: false, error: `${skill} is not a Skill the ${playbook.name} Playbook allows.` };
        const name = jobName(skill, purpose);
        if (purposeWords(name) === "") return { ok: false, error: "A Job needs a stated purpose." };
        const twin = running(sitting).find((r) => r.role !== "conductor" && isFor(r, name));
        if (twin)
          return { ok: false, error: `A Job for "${twin.purpose}" is already running (${twin.skill}).` };
        // Two purposes alike in their first 60 characters would share a folder, and write over each
        // other (#93). The same purpose works on its prototype again, in its folder (#105).
        const folder = prototypeFolder(name);
        const sharer = prototypeSkills.has(skill)
          ? sitting.prototypes.find(
              (p) => prototypeFolder(p.purpose) === folder && purposeWords(p.purpose) !== purposeWords(name),
            )
          : undefined;
        if (sharer)
          return {
            ok: false,
            error: `The prototype for "${sharer.purpose}" already runs in the folder prototypes/${folder}: give this one a purpose whose first words differ.`,
          };
        const started = startJob(record, sitting, "background", skill, name);
        started.job.sendTurn(`/${skill} ${name}\n\nThe conversation so far:\n${transcript(record)}`);
        if (byOwner) decide(record, `Start ${shortName(skill)}: ${name}`);
        return done();
      },
      stopJob({ purpose, byOwner }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        const target = running(sitting).find((r) => r.role === "background" && isFor(r, purpose));
        // A prototype runs on between its Jobs' rounds of work, until the owner stops it by name (#105).
        const prototype = byOwner ? (target?.prototype?.of ?? prototypeRuns(sitting, purpose)) : undefined;
        if (!target && !prototype)
          return {
            ok: false,
            error:
              !byOwner && prototypeRuns(sitting, purpose)
                ? `The prototype "${purpose}" stops only at the owner's word, and no Job works on it now.`
                : `No background Job or prototype for "${purpose}" is running.`,
          };
        if (target)
          end(
            sitting,
            target,
            "stopped",
            byOwner ? "Stopped at the owner's word" : "Stopped by the Conductor",
          );
        if (prototype) stopPrototype(sitting, prototype);
        const stopped = target ?? prototype!;
        if (byOwner) decide(record, `Stop ${shortName(stopped.skill!)}: ${stopped.purpose}`);
        return done();
      },
      switchInterviewer({ skill, line, byOwner }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (!playbook.interviewers.includes(skill))
          return { ok: false, error: `${skill} cannot be Interviewer in the ${playbook.name} Playbook.` };
        if (skill === sitting.interviewerSkill && sitting.interviewer)
          return { ok: false, error: `${skill} is already the Interviewer.` };
        // A restart of the same Skill says no line, so it needs none.
        if (line.trim() === "" && skill !== sitting.interviewerSkill) return { ok: false, error: NO_LINE };
        // Restarting the pinned Interviewer after it stopped is not a switch away from it.
        if (sitting.pinned && !byOwner && skill !== sitting.interviewerSkill) {
          const pinned = `The owner pinned ${sitting.interviewerSkill}; it is not switched until they release it.`;
          if (sitting.suggested)
            return { ok: false, error: `${pinned} You have already suggested a switch.` };
          sitting.suggested = true;
          const from = shortName(sitting.interviewerSkill);
          const to = shortName(skill);
          const suggestion: Question = {
            spoken: `You pinned ${from}; switch to ${to} for this? I'd switch.`,
            tag: "nice-to-know",
            recommended: `Switch to ${to}`,
            longForm: `The Conductor would switch the Interviewer from ${from} to ${to}, announcing it with: "${line.trim()}". Say yes to switch, or stay in ${from}.`,
            id: `q${++questionSeq}`,
            owner: self.id,
            seq: questionSeq,
            asked: false,
          };
          sitting.questions.push(suggestion);
          sitting.suggestion = suggestion.id;
          // Not asked now: the Interviewer's questions for this gap, blocking ones among them, come first.
          changed();
          return {
            ok: false,
            error: `${pinned} Your switch is queued for the owner as a nice-to-know question; if they say yes, switch with by_owner true.`,
          };
        }
        if (byOwner) {
          decide(
            record,
            `Interviewer: ${shortName(skill)}${sitting.pinned ? ` (pin on ${shortName(sitting.interviewerSkill)} released)` : ""}`,
          );
          sitting.pinned = false;
        }
        switchTo(record, sitting, skill, line);
        return done();
      },
      pin({ skill, line }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (sitting.pinned && (skill === null || skill === sitting.interviewerSkill))
          return { ok: false, error: `${sitting.interviewerSkill} is already pinned.` };
        if (skill !== null && skill !== sitting.interviewerSkill) {
          if (!playbook.interviewers.includes(skill))
            return { ok: false, error: `${skill} cannot be Interviewer in the ${playbook.name} Playbook.` };
          if (line.trim() === "") return { ok: false, error: NO_LINE };
          switchTo(record, sitting, skill, line);
        }
        sitting.pinned = true;
        sitting.suggested = false;
        decide(record, `Pin the Interviewer: ${shortName(sitting.interviewerSkill)}`);
        return done();
      },
      unpin() {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (!sitting.pinned) return { ok: false, error: "The Interviewer is not pinned." };
        sitting.pinned = false;
        withdrawSuggestion(sitting);
        decide(record, `Release the pin on ${shortName(sitting.interviewerSkill)}`);
        return done();
      },
      status() {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        // A Job that finished since the last gap is announced first, with what it found.
        sayFinished(record, sitting);
        utter(record, sitting, statusLine(sitting), null);
        return done();
      },
      showPrototype({ purpose }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (showPrototype(sitting, purpose)) return done();
        const tabs = inWebView(sitting).map((r) => `"${r.purpose}"`);
        return {
          ok: false,
          error: `No prototype for "${purpose.trim()}" is in the Web view. It has: ${tabs.join(", ") || "none"}.`,
        };
      },
      releaseTicket({ number }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        const held = (current(record).tickets ?? []).filter((t) => t.held !== undefined);
        const ticket = held.find((t) => t.number === number);
        if (!ticket) {
          const list = held.map((t) => `#${t.number} (for "${t.held}")`).join(", ") || "none";
          return { ok: false, error: `Ticket #${number} is not held. Held Tickets: ${list}.` };
        }
        decide(record, `Release Ticket #${number}: ${ticket.title}`);
        void releaseHeld(record, (t) => t.number === number);
        return done();
      },
      pullInMain() {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        const building = sitting.prototypes;
        if (building.length === 0)
          return { ok: false, error: "No prototype is running, so there is no branch to pull main into." };
        decide(record, "Pull in main");
        // The Interviewer heard the owner's words too: Riffbook does this, so it must not. Told
        // once for the whole request; a prototype Interviewer is told how its own pull went instead.
        const others = building.filter((p) => p.job !== sitting.interviewer).map((p) => `"${p.purpose}"`);
        if (sitting.interviewer && others.length > 0)
          sitting.interviewer.job.sendTurn(
            `Riffbook: Riffbook is pulling \`main\` into the prototype${others.length > 1 ? "s" : ""} ${others.join(", ")} for the owner, and tells them how it went. ` +
              "Do not reply about it, and never tell the owner to pull it in or run git themselves.",
          );
        pullInMain(record, sitting, [...building]);
        return done();
      },
      text(delta) {
        if (!live()) return;
        self.text += delta;
        changed();
      },
      failed(failure) {
        if (!live()) return;
        end(sitting, self, "failed", `Failed: ${failureText(failure)}`);
        changed();
      },
    };
  };

  const startConductor = (record: SessionRecord, sitting: Sitting): JobRecord => {
    const self = {
      id: ++jobSeq,
      role: "conductor",
      skill: null,
      purpose: CONDUCTOR_PURPOSE,
      status: "running",
      events: ["Started"],
      text: "",
    } as JobRecord;
    self.job = jobs.startConductor(conductorCalls(record, sitting, self));
    sitting.jobs.push(self);
    sitting.conductor = self;
    self.job.sendTurn(
      [
        `The ${playbook.name} Playbook.`,
        `Skills it allows: ${playbook.skills.join(", ")}`,
        `Skills that may be Interviewer: ${playbook.interviewers.join(", ")}`,
        `Route: ${playbook.route.map((s) => `${s.step} (${s.skills.join(", ") || "the agent runner"})`).join(" → ")}`,
      ].join("\n"),
    );
    return self;
  };

  /** While "New project…" creates or "Adopt repo…" adopts, the owner waits on its confirm, to see how it ends. */
  const creatingProject = () =>
    (place.kind === "new-project" && place.creating) || (place.kind === "adopt" && place.adopting);

  /**
   * Typed and spoken turns alike end here, in the open Session: the first starts its
   * Interviewer and the Conductor, later ones go to them and to the background Jobs.
   */
  const finishTurn = (text: string) => {
    const open = talking();
    const turn = text.trim();
    if (!open || turn === "") return;
    // The turn has ended, even if Flux has not said so yet ("go ahead"): routing may go on.
    midTurn = false;
    const { record, sitting } = open;
    const earlier = [...record.transcript];
    // A suggestion already asked is answered by this turn: the Conductor sees it once more, with it.
    const answered = sitting.questions.find((q) => q.id === sitting.suggestion && q.asked);
    const chip = sitting.chip;
    sitting.chip = null;
    say(record, "owner", turn, chip);
    sitting.notice = null;
    sitting.owed = true;
    sitting.halted = false;
    sayPulled(record, sitting);
    sayFinished(record, sitting);
    askNext(record, sitting);
    // The Jobs never saw the Conductor's suggestion, so a "yes" to it must not accept one of theirs.
    const pointed = chip ? `\n\n(${pointedAt(chip)})` : "";
    const forJobs = answered
      ? `${turn}${pointed}\n\n(This answers Riffbook's question "${answered.spoken}", not one of yours.)`
      : turn + pointed;
    if (sitting.interviewer)
      sitting.interviewer.job.sendTurn(`${forJobs}${prototypesNote(sitting, sitting.interviewer)}`);
    else {
      const skill = sitting.interviewerSkill;
      const started = startJob(record, sitting, "interviewer", skill, INTERVIEWER_PURPOSE);
      started.job.sendTurn(firstTurn(skill, earlier, `${forJobs}${prototypesNote(sitting, started)}`));
    }
    for (const job of running(sitting)) if (job.role === "background") job.job.sendTurn(forJobs);
    (sitting.conductor ?? startConductor(record, sitting)).job.sendTurn(
      `${standing(sitting)}\n\nThe owner's turn: ${turn}${pointed}`,
    );
    if (answered) {
      sitting.questions = sitting.questions.filter((q) => q !== answered);
      if (sitting.suggestion === answered.id) sitting.suggestion = null;
    }
  };

  const stopHold = () => {
    cancelHold?.();
    cancelHold = undefined;
  };

  /** Ends the spoken turn now with what was said so far, if anything was. */
  const endSpokenTurn = (lastWords: string) => {
    stopHold();
    const text = join(held, lastWords);
    held = "";
    speaking = "";
    finishTurn(text);
  };

  /** Changes the mic. Muting it, or letting go of the talk key, mid-turn ends that turn. */
  const changeMic = (change: MicChange) => {
    const wasLive = micLive();
    if (typeof change.muted === "boolean") mic.muted = change.muted;
    if (change.mode === "open" || change.mode === "hold-to-talk") mic.mode = change.mode;
    if (typeof change.holding === "boolean") mic.holding = change.holding;
    // Muting or letting go of the talk key mid-turn sends Flux no more audio, so it would
    // never end that turn: it ends now with what was heard, as "go ahead" ends it.
    if (wasLive && !micLive()) {
      midTurn = false;
      if (speaking !== "") {
        forced = true;
        turnEvents.forceEndTurn();
        endSpokenTurn(speaking);
      }
      const open = talking();
      if (open) sayPulled(open.record, open.sitting);
    }
  };

  /** The owner talks over the agent: the first word that is not a backchannel stops its voice. */
  const bargeIn = (record: SessionRecord, sitting: Sitting, words: string) => {
    if (!sitting.playing || !hasRealWord(words)) return;
    hushSpeech(record, sitting);
  };

  const onTurnEvent = (event: TurnEvent) => {
    if (forced) {
      if (event.type === "StartOfTurn") forced = false;
      else {
        if (event.type === "EndOfTurn") forced = false;
        return;
      }
    }
    // Words are heard only in an open Session that is not Done.
    const open = talking();
    if (!open) return;
    switch (event.type) {
      case "StartOfTurn":
        stopHold();
        return;
      case "Update": {
        const words = event.transcript.trim();
        if (words === speaking) return;
        const goAhead = words.match(GO_AHEAD);
        if (goAhead) {
          forced = true;
          turnEvents.forceEndTurn();
          endSpokenTurn(beforeGoAhead(words, goAhead));
          changed();
          return;
        }
        bargeIn(open.record, open.sitting, words);
        if (words !== "") stopHold();
        speaking = words;
        // Only a running Interviewer hears live words; the first turn starts it.
        open.sitting.interviewer?.job.sendLiveWords(liveWords());
        changed();
        return;
      }
      case "EndOfTurn": {
        const words = event.transcript.trim();
        bargeIn(open.record, open.sitting, words);
        // "go ahead" heard first in Flux's own end of turn: Flux has ended it, so no hold.
        const goAhead = words.match(GO_AHEAD);
        if (goAhead) {
          endSpokenTurn(beforeGoAhead(words, goAhead));
          changed();
          return;
        }
        held = join(held, words);
        speaking = "";
        stopHold();
        if (held !== "")
          cancelHold = clock.setTimeout(() => {
            cancelHold = undefined;
            endSpokenTurn("");
            changed();
          }, settings.holdMs);
        // A turn of no words (a cough) ends no turn, but the owner is quiet again.
        else sayPulled(open.record, open.sitting);
        changed();
        return;
      }
    }
  };

  turnEvents.subscribe(onTurnEvent);
  tuneFlux();

  return {
    showProjects() {
      if (!creatingProject()) showProjects();
    },
    pickProject(path) {
      if (creatingProject()) return;
      const project = listProjects().find((p) => p.path === path);
      if (project) go({ kind: "project", project });
    },
    async adoptRepo() {
      // "Adopt repo…" is on the picker only: an open Session is never left for the dialog.
      if (place.kind !== "projects") return;
      const asked = place;
      const path = await projects.chooseFolder();
      const project = path === undefined ? undefined : projects.inspect(path);
      if (!project) return;
      const listed = listProjects().find((p) => p.path === project.path);
      // A repo already in home's AGENTS.md is a Project already: it is not adopted again.
      const remote = listed ? undefined : await projects.githubRemote(project.path);
      // The owner moved on while Riffbook asked: leave them be.
      if (place !== asked) return;
      if (listed) return go({ kind: "project", project: listed });
      go({
        kind: "adopt",
        project,
        remote: remote ?? null,
        adopting: false,
        error: remote
          ? null
          : `${project.path} has no GitHub remote: it is not the top of a git clone, or its origin is not on github.com. The agent runner builds only GitHub repos, so Riffbook adopts only their clones.`,
        adopted: null,
      });
    },
    async confirmAdopt() {
      if (place.kind !== "adopt" || !place.remote || place.adopting || place.adopted) return;
      const { project, remote } = place;
      const adopting: Adopt = { ...place, adopting: true, error: null };
      go(adopting);
      try {
        const installed = await projects.adopt(project, remote);
        go({
          ...adopting,
          adopting: false,
          adopted: {
            prUrl: installed.prUrl ?? null,
            output: installed.output,
            checklist: ownerChecklist(remote),
          },
        });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        go({ ...adopting, adopting: false, error: `Could not adopt ${project.name}: ${why}` });
      }
    },
    newProject() {
      if (place.kind === "projects") {
        go({ kind: "new-project", name: "", whatItIs: "", confirm: null, creating: false, error: null });
      } else if (place.kind === "new-project" && !place.creating) {
        go({ ...place, confirm: null, error: null });
      }
    },
    nameNewProject(text, whatItIsText) {
      if (place.kind !== "new-project" || place.creating) return;
      const name = text.trim();
      const whatItIs = oneLine(whatItIsText);
      const path = projects.newProjectPath(name);
      const error = !isRepoName(name)
        ? BAD_REPO_NAME
        : projects.inspect(path) || projects.apps().some((p) => p.path === path)
          ? `~/code/${name} already exists.`
          : whatItIs === ""
            ? NO_WHAT_IT_IS
            : null;
      const confirm = error ? null : { path, whatItIs };
      go({ kind: "new-project", name, whatItIs, confirm, creating: false, error });
    },
    async createNewProject() {
      if (place.kind !== "new-project" || !place.confirm || place.creating) return;
      const { name, whatItIs } = place;
      const creating: NewProject = { ...place, creating: true, error: null };
      go(creating);
      let project: ProjectRef;
      try {
        project = await projects.create(name, whatItIs);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        go({ ...creating, creating: false, error: `Could not create ${name}: ${why}` });
        return;
      }
      // Nothing leaves the confirm while creating, so the owner is still waiting on it.
      go({ kind: "project", project });
    },
    showProjectHome() {
      const project = currentProject();
      if (project) go({ kind: "project", project });
    },
    newSession() {
      if (place.kind !== "project") return;
      const { project } = place;
      // Past the kept Sessions and any earlier Session's worktree or branch, which outlive the
      // app data (a new Mac, or the app data cleared) (#78).
      const taken = [...appData.sessionIds(project.path), ...prototypes.takenSessionIds(project.path)].map(
        Number,
      );
      const record: SessionRecord = {
        id: String(Math.max(0, ...taken.filter(Number.isFinite)) + 1),
        projectPath: project.path,
        state: "Talking",
        startedAt: clock.now(),
        playbook: playbook.name,
        jobs: [],
        decisions: [],
        transcript: [],
      };
      appData.saveSession(record);
      go({ kind: "session", project, record, sitting: newSitting() });
    },
    openSession(id) {
      if (place.kind !== "project") return;
      const record = appData.sessions(place.project.path).find((s) => s.id === id);
      if (!record) return;
      // Opening a Session starts a sitting: a Building one is Talking again; a Done one is read.
      if (record.state === "Building") {
        record.state = "Talking";
        appData.saveSession(record);
      }
      go({ kind: "session", project: place.project, record, sitting: newSitting() });
      // A prototype's branch whose link from the Spec failed in an earlier sitting is tried again.
      void linkPrototype(record);
      // No prototype runs in a new sitting: a Ticket still held from an earlier one is released.
      void releaseHeld(record, () => true);
    },
    typedTurn(text) {
      if (!talking() || text.trim() === "") return;
      // Held spoken words came first, so they end first.
      if (held !== "") endSpokenTurn("");
      finishTurn(text);
      changed();
    },
    audio(frame) {
      if (micLive()) turnEvents.sendAudio(frame);
    },
    setMic(change) {
      const paused = talking()?.sitting.paused;
      if (paused && typeof change.muted === "boolean" && change.muted !== mic.muted) paused.micTouched = true;
      changeMic(change);
      changed();
    },
    setPaused(paused) {
      const open = talking();
      if (!open || typeof paused !== "boolean" || paused === (open.sitting.paused !== null)) return;
      const { record, sitting } = open;
      if (paused) {
        // The question being asked, or waiting behind the line playing, goes back to the top of the queue.
        const cutOff = [sitting.playingQuestion, ...sitting.lineup.map((line) => line.question)].find(
          (q): q is Question => q !== null,
        );
        sitting.lineup = sitting.lineup.filter((line) => line.question === null);
        hushSpeech(record, sitting);
        if (cutOff && sitting.questions.includes(cutOff)) {
          cutOff.asked = false;
          sitting.first = cutOff;
        }
        sitting.paused = { micBefore: mic.muted, micTouched: false };
        changeMic({ muted: true });
      } else {
        const { micBefore, micTouched } = sitting.paused!;
        sitting.paused = null;
        if (!micTouched) changeMic({ muted: micBefore });
        // The top queued question is asked at once; with none queued, the next comes after the owner's turn.
        if (waiting(sitting).length > 0) {
          sitting.owed = true;
          askNext(record, sitting);
        } else if (sitting.thinking) startCue(sitting);
      }
      changed();
    },
    changeSettings(change) {
      const next = { ...settings, keyterms: [...settings.keyterms] };
      const { holdMs, eotThreshold, keyterms } = change;
      if (typeof holdMs === "number" && Number.isFinite(holdMs) && holdMs >= 0 && holdMs <= MAX_HOLD_MS) {
        next.holdMs = holdMs;
      }
      if (typeof eotThreshold === "number" && eotThreshold >= 0.5 && eotThreshold <= 0.9) {
        next.eotThreshold = eotThreshold;
      }
      if (Array.isArray(keyterms)) {
        next.keyterms = keyterms
          .filter((term): term is string => typeof term === "string")
          .map((term) => term.trim())
          .filter((term) => term !== "");
      }
      const fluxChanged =
        next.eotThreshold !== settings.eotThreshold ||
        next.keyterms.join("\n") !== settings.keyterms.join("\n");
      if (!fluxChanged && next.holdMs === settings.holdMs) return;
      settings = next;
      if (fluxChanged) tuneFlux();
      changed();
    },
    hush() {
      const open = talking();
      if (!open) return;
      hushSpeech(open.record, open.sitting);
      changed();
    },
    stopTurn() {
      const open = talking();
      if (!open) return;
      const { record, sitting } = open;
      hushSpeech(record, sitting);
      sitting.owed = false;
      sitting.thinking = false;
      sitting.halted = true;
      sitting.interviewer?.job.interrupt();
      changed();
    },
    setVoiceMuted(muted) {
      if (typeof muted !== "boolean" || muted === voiceMuted) return;
      voiceMuted = muted;
      if (place.kind === "session") {
        if (muted) hushSpeech(place.record, place.sitting);
        // A direct question still waiting on its reply plays its cue again.
        else if (place.sitting.thinking) startCue(place.sitting);
      }
      changed();
    },
    setAzureSpeechKey(key, region) {
      const trimmed = key.trim();
      const where = region.trim().toLowerCase();
      if (trimmed === "" || !/^[a-z0-9]+$/.test(where)) return;
      if (!azureSpeechKeyStatus(keys).editable) return;
      keys.save({ AZURE_SPEECH_KEY: trimmed, AZURE_SPEECH_REGION: where });
      changed();
    },
    setDeepgramKey(key) {
      const trimmed = key.trim();
      if (trimmed === "") return;
      if (!deepgramKeyStatus(keys).editable) return;
      keys.save({ DEEPGRAM_API_KEY: trimmed });
      changed();
    },
    async confirm(id) {
      const open = talking();
      const confirm = open?.sitting.confirms.find((c) => c.id === id);
      if (!open || !confirm) return;
      open.sitting.confirms = open.sitting.confirms.filter((c) => c !== confirm);
      changed();
      const { title, body } = confirm;
      if (confirm.kind === "spec") await createSpec(open.record, { title, body });
      else await fileTicket(open.record, { title, body }, confirm.prototype);
    },
    checkBuild() {
      checking ??= checkBuild().finally(() => {
        checking = undefined;
      });
      return checking;
    },
    decline(id) {
      const open = talking();
      if (!open || !open.sitting.confirms.some((c) => c.id === id)) return;
      open.sitting.confirms = open.sitting.confirms.filter((c) => c.id !== id);
      changed();
    },
    setPicking(on) {
      const open = talking();
      if (!open || open.sitting.picking === on) return;
      open.sitting.picking = on;
      changed();
    },
    pick(target) {
      const open = talking();
      if (!open?.sitting.picking) return;
      const { record } = open;
      if (target.kind === "ticket") {
        const ticket = (record.tickets ?? []).find((t) => t.number === target.number);
        if (ticket) takePick({ kind: "ticket", number: ticket.number, title: ticket.title });
        return;
      }
      // By its place, as two sections can share a heading; the heading checks the Spec was not
      // rewritten under the owner's click.
      const section = record.spec
        ? specSections(record.spec.title, record.spec.body)[target.index]
        : undefined;
      if (section?.heading === target.heading) takePick({ kind: "spec-section", ...section });
    },
    dropChip() {
      const open = talking();
      if (!open?.sitting.chip) return;
      open.sitting.chip = null;
      changed();
    },
    showPrototype(purpose) {
      const open = talking();
      if (open) showPrototype(open.sitting, purpose);
    },
    viewModel,
    onViewModel(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * What a new Interviewer is opened with: its Skill and the owner's turn and, when the Session
 * already has a transcript (it was reopened, or its last Interviewer stopped), that transcript
 * first, so the Interviewer continues the Session instead of starting it over.
 */
function firstTurn(skill: string, earlier: TranscriptEntry[], turn: string): string {
  const command = `/${skill}`;
  if (earlier.length === 0) return `${command} ${turn}`;
  const lines = earlier.map(transcriptLine);
  return `${command} Continuing this Session. Its transcript so far:\n\n${lines.join("\n")}\n\nThe owner's turn now: ${turn}`;
}

/**
 * What adopting leaves for the owner, which Riffbook cannot do for them (the Kit's runner setup
 * doc, steps 3, 4 and 7), for the repo at `remote` (`https://github.com/<owner>/<repo>`).
 */
function ownerChecklist(remote: string): string[] {
  const repo = remote.replace(/^https:\/\/github\.com\//, "");
  return [
    "Merge the installer's pull request once its checks are green.",
    `Set the repo's secrets CLAUDE_CODE_OAUTH_TOKEN and WORKFLOW_INSTALL_TOKEN, pasting each at the prompt of \`gh secret set <name> --repo ${repo}\` in a terminal.`,
    `Turn on auto-merge (the Kit's runner setup doc, step 7): \`gh api -X PATCH repos/${repo} -F allow_auto_merge=true\`, a branch rule on main that requires the CI checks, then \`gh variable set AGENT_AUTOMERGE --body true --repo ${repo}\`.`,
  ];
}

/**
 * One transcript line as Jobs read it; a line the owner cut off says so, and an owner's turn says
 * what they pointed at with it, as the Jobs then running were told.
 */
function transcriptLine(entry: TranscriptEntry): string {
  const who = entry.speaker === "owner" ? "Owner" : "Interviewer";
  const pointed = entry.pick ? ` (${pointedAt(entry.pick)})` : "";
  return `${who}: ${entry.text}${entry.cut ? " [cut off by the owner]" : ""}${pointed}`;
}

/** A Session's Build rows: one per released Ticket, oldest first, as GitHub last said. */
function buildRows(record: SessionRecord): BuildRow[] {
  return released(record).map(({ number, title, build }) => ({
    number,
    title,
    state: build?.state ?? "waiting",
    url: build?.url ?? null,
    pullUrl: build?.pullUrl ?? null,
  }));
}

/** The Tickets of a Session released to the agent runner, oldest first. */
function released(record: SessionRecord): FiledTicket[] {
  return (record.tickets ?? []).filter((t) => t.released);
}

/**
 * Where a Ticket is with the agent runner, from what GitHub shows. The runner's labels say where
 * its agent is; its pull request says how far the work got; done beats everything.
 */
function toBuild(issue: IssueOnGitHub): TicketBuild {
  const live = issue.pulls.filter((p) => p.state === "open");
  const merged = issue.pulls.filter((p) => p.state === "merged");
  const has = (label: string) => issue.labels.includes(label);
  const state: BuildState =
    issue.closedAs === "completed"
      ? "merged"
      : // Closed as not planned is never built, even with a pull request merged for it.
        issue.closedAs === "not-planned"
        ? "parked"
        : merged.length > 0
          ? "merged"
          : has(READY_FOR_HUMAN)
            ? "parked"
            : has(NEEDS_OWNER)
              ? "needs you"
              : live.some((p) => !p.draft)
                ? "in review"
                : live.length > 0
                  ? "draft PR"
                  : has(AGENT_WORKING)
                    ? "agent working"
                    : "waiting";
  return {
    state,
    url: issue.url,
    pullUrl: (merged.at(-1) ?? live.at(-1))?.url ?? null,
    completed: issue.closedAs === "completed",
  };
}

function summary(record: SessionRecord): SessionSummary {
  return { id: record.id, title: title(record), state: record.state, startedAt: record.startedAt };
}

function title(record: SessionRecord): string {
  const first = record.transcript.find((entry) => entry.speaker === "owner")?.text.replace(/\s+/g, " ");
  if (!first) return "New Session";
  if (first.length <= TITLE_LENGTH) return first;
  const cut = first.slice(0, TITLE_LENGTH);
  const space = cut.lastIndexOf(" ");
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

/** Sounds that say "go on" rather than "stop": they never barge in. */
const BACKCHANNELS = new Set([
  "mm",
  "mmm",
  "mm-hm",
  "mm-hmm",
  "mhm",
  "hm",
  "hmm",
  "uh-huh",
  "uh",
  "um",
  "ah",
  "oh",
  "yeah",
  "yep",
  "yup",
  "okay",
  "ok",
]);

/** Whether `words` hold a word that is not a backchannel. */
function hasRealWord(words: string): boolean {
  return words
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}'-]+/gu, "").replace(/^[-']+|[-']+$/g, ""))
    .some((word) => word !== "" && !BACKCHANNELS.has(word));
}

/** The words of `text` heard in its first `chars` characters; a word cut midway is not heard. */
function heardPart(text: string, chars: number): string {
  if (chars >= text.length) return text;
  const cut = text.slice(0, Math.max(0, chars));
  const whole = /\s/.test(text[cut.length] ?? " ") ? cut : cut.slice(0, cut.search(/\S*$/));
  return whole.trimEnd();
}

/** The words said before "go ahead", without the punctuation that led into it. */
function beforeGoAhead(words: string, goAhead: RegExpMatchArray): string {
  return words.slice(0, goAhead.index).replace(/[\s,;:-]+$/, "");
}

/** A day as `YYYY-MM-DD` (UTC), for the Spec's update comments. */
function day(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function join(before: string, after: string): string {
  return before === "" ? after : after === "" ? before : `${before} ${after}`;
}
