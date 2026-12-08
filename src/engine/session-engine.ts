import type {
  AskedQuestion,
  Job,
  JobCalls,
  JobFailure,
  ProjectRef,
  QuestionTag,
  SessionAdapters,
  SessionRecord,
  TranscriptEntry,
  TurnEvent,
} from "./adapters";
import type { MicState, QuestionView, Screen, SessionSummary, ViewModel, VoiceSettings } from "./view-model";

/** The mic controls the owner can change; `live` follows from them. */
export type MicChange = Partial<Omit<MicState, "live">>;

/** The voice front's starting settings, from the spec's Voice front decisions. */
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { holdMs: 1_500, eotThreshold: 0.7, keyterms: [] };

const MAX_HOLD_MS = 10_000;
/** "go ahead" as words of their own, and anything said after it in the same breath. */
const GO_AHEAD = /\bgo ahead\b.*$/is;

/** The one Playbook v1 has; every Session runs it. */
const PLAYBOOK = "Discovery";
const TITLE_LENGTH = 60;

/** The Skill the Interviewer starts on, until the Playbook names it. */
const STARTING_INTERVIEWER = "mattpocock-skills:grilling";

const TAG_ORDER: Record<QuestionTag, number> = { blocking: 0, useful: 1, "nice-to-know": 2 };

const NOT_LOGGED_IN =
  "Riffbook uses your Claude login and found none. Run `claude auth login` in a terminal, then send your turn again.";

/**
 * The Session engine: every rule of a Session, behind this interface. The agent host
 * drives it with what the owner does and renders what it reports through `onViewModel`.
 *
 * Riffbook opens on the Project picker. Picking a Project opens its home, which lists its
 * Sessions; from there the owner starts a Session or opens one. A Session belongs to the
 * Project it was started in for good, and is kept in app data with its transcript. The
 * open Session's first turn, typed or spoken, starts its Interviewer; leaving the Session
 * closes it. The mic is heard only while a Session is open and not Done.
 */
export interface SessionEngine {
  /** Back to the Project picker, rescanning `~/code`. */
  showProjects(): void;
  /** Opens the home of a Project in the picker's list. Any other path is ignored. */
  pickProject(path: string): void;
  /**
   * "Add folder…" on the picker: asks the owner for a folder, adds it to the list and opens its
   * home. Ignored on any other screen.
   */
  addFolder(): Promise<void>;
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
  /** The owner entered their Deepgram key. A blank one is ignored. */
  setDeepgramKey(key: string): void;
  /** A copy of what the panes should show now. */
  viewModel(): ViewModel;
  /** Calls `listener` with the new view model after each change, until unsubscribed. */
  onViewModel(listener: (viewModel: ViewModel) => void): () => void;
}

type Place =
  | { kind: "projects"; projects: ProjectRef[] }
  | { kind: "project"; project: ProjectRef }
  | { kind: "session"; project: ProjectRef; record: SessionRecord; sitting: Sitting };

/** What an open Session holds while it is open, and drops when the owner leaves it. */
interface Sitting {
  questions: Question[];
  activity: string;
  notice: string | null;
  interviewer: { job: Job; id: number } | null;
  /** The owner's last turn has not had its one line yet. */
  owed: boolean;
}

interface Question extends AskedQuestion {
  id: string;
  /** The Job that asked it: only that Job may drop it. */
  owner: number;
  /** Ask order, for oldest-first within a tag. */
  seq: number;
  asked: boolean;
}

const newSitting = (): Sitting => ({
  questions: [],
  activity: "",
  notice: null,
  interviewer: null,
  owed: false,
});

export function createSessionEngine(adapters: SessionAdapters): SessionEngine {
  const { clock, jobs, projects, appData, turnEvents, keys } = adapters;
  const listeners = new Set<(viewModel: ViewModel) => void>();
  let questionSeq = 0;
  let jobSeq = 0;

  let settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, keyterms: [] };
  const mic = { muted: false, mode: "open" as MicState["mode"], holding: false };

  // A spoken turn can run across several Flux turns: `held` is the words of those Flux
  // has ended while the hold runs, `speaking` the words of the Flux turn under way.
  let held = "";
  let speaking = "";
  let cancelHold: (() => void) | undefined;
  /** After "go ahead", or leaving a Session mid-turn, Flux's own end of that turn is ignored. */
  let forced = false;

  const liveWords = () => join(held, speaking);

  const listProjects = (): ProjectRef[] => {
    const found = new Map<string, ProjectRef>();
    for (const project of projects.scan()) found.set(project.path, project);
    for (const path of appData.addedFolders()) {
      const project = projects.inspect(path);
      if (project && !found.has(path)) found.set(path, project);
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  };

  let place: Place = { kind: "projects", projects: listProjects() };

  const currentProject = (): ProjectRef | undefined =>
    place.kind === "projects" ? undefined : place.project;

  /** The open Session the owner can talk in: open, and not Done. */
  const talking = () => (place.kind === "session" && place.record.state !== "Done" ? place : undefined);
  const micLive = () => talking() !== undefined && !mic.muted && (mic.mode === "open" || mic.holding);

  const viewModel = (): ViewModel => ({
    screen: structuredClone(screen()),
    voice: {
      settings: { ...settings, keyterms: [...settings.keyterms] },
      mic: { ...mic, live: micLive() },
      hasDeepgramKey: keys.hasDeepgramKey(),
    },
  });

  const view = (q: Question): QuestionView => ({
    id: q.id,
    spoken: q.spoken,
    tag: q.tag,
    recommended: q.recommended,
    longForm: q.longForm,
  });
  const waiting = (sitting: Sitting) =>
    sitting.questions
      .filter((q) => !q.asked)
      .sort((a, b) => TAG_ORDER[a.tag] - TAG_ORDER[b.tag] || a.seq - b.seq);

  const screen = (): Screen => {
    switch (place.kind) {
      case "projects":
        return { kind: "projects", projects: place.projects };
      case "project":
        return {
          kind: "project",
          project: place.project,
          sessions: appData
            .sessions(place.project.path)
            .sort((a, b) => b.startedAt - a.startedAt || Number(b.id) - Number(a.id))
            .map(summary),
        };
      case "session": {
        const { record, sitting } = place;
        return {
          kind: "session",
          project: place.project,
          session: { ...summary(record), readOnly: record.state === "Done" },
          interview: { entries: record.transcript, live: liveWords(), notice: sitting.notice },
          work: {
            questions: {
              asked: sitting.questions.filter((q) => q.asked).map(view),
              queued: waiting(sitting).map(view),
            },
            activity: sitting.activity,
          },
        };
      }
    }
  };

  /**
   * Leaving an open Session ends its sitting: its Interviewer is closed, and heard no more. Words
   * spoken in it and not yet a turn are dropped, and Flux's turn under way is ended unheard.
   */
  const go = (next: Place) => {
    if (place.kind === "session") {
      place.sitting.interviewer?.job.close();
      place.sitting.interviewer = null;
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

  const showProjects = () => go({ kind: "projects", projects: listProjects() });

  /** Adds a line to the Session's transcript and keeps it in app data. */
  const say = (record: SessionRecord, speaker: TranscriptEntry["speaker"], text: string) => {
    record.transcript.push({ id: `entry-${record.transcript.length + 1}`, speaker, text, at: clock.now() });
    appData.saveSession(record);
  };

  /** At the gap after the owner's turn, the top question is shown, once per turn. */
  const askNext = (record: SessionRecord, sitting: Sitting) => {
    const top = waiting(sitting)[0];
    if (!sitting.owed || !top) return;
    sitting.owed = false;
    top.asked = true;
    say(record, "agent", top.spoken);
  };

  const startInterviewer = (record: SessionRecord, sitting: Sitting): Job => {
    const id = ++jobSeq;
    const live = () => sitting.interviewer?.id === id;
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
      reply(spoken) {
        if (!live()) return;
        sitting.owed = false;
        say(record, "agent", spoken);
        changed();
      },
      text(delta) {
        if (!live()) return;
        sitting.activity += delta;
        changed();
      },
      failed(failure) {
        if (!live()) return;
        stopInterviewer(sitting, failure);
        changed();
      },
    };
    const job = jobs.start({ skill: STARTING_INTERVIEWER, interviewer: true }, calls);
    sitting.interviewer = { job, id };
    return job;
  };

  const stopInterviewer = (sitting: Sitting, failure: JobFailure) => {
    if (!sitting.interviewer) return;
    const { job, id } = sitting.interviewer;
    sitting.interviewer = null;
    job.close();
    sitting.questions = sitting.questions.filter((q) => q.owner !== id);
    sitting.notice =
      failure.kind === "not-logged-in"
        ? NOT_LOGGED_IN
        : `The Interviewer stopped: ${failure.message}. Send a turn to start it again.`;
  };

  /**
   * Typed and spoken turns alike end here, in the open Session: the first starts its
   * Interviewer, later ones go to it.
   */
  const finishTurn = (text: string) => {
    const open = talking();
    const turn = text.trim();
    if (!open || turn === "") return;
    const { record, sitting } = open;
    const earlier = [...record.transcript];
    say(record, "owner", turn);
    sitting.notice = null;
    sitting.owed = true;
    askNext(record, sitting);
    if (sitting.interviewer) sitting.interviewer.job.sendTurn(turn);
    else startInterviewer(record, sitting).sendTurn(firstTurn(earlier, turn));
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
          endSpokenTurn(words.slice(0, goAhead.index).replace(/[\s,;:-]+$/, ""));
          changed();
          return;
        }
        if (words !== "") stopHold();
        speaking = words;
        // Only a running Interviewer hears live words; the first turn starts it.
        open.sitting.interviewer?.job.sendLiveWords(liveWords());
        changed();
        return;
      }
      case "EndOfTurn": {
        held = join(held, event.transcript.trim());
        speaking = "";
        stopHold();
        if (held !== "")
          cancelHold = clock.setTimeout(() => {
            cancelHold = undefined;
            endSpokenTurn("");
            changed();
          }, settings.holdMs);
        changed();
        return;
      }
    }
  };

  turnEvents.subscribe(onTurnEvent);
  tuneFlux();

  return {
    showProjects,
    pickProject(path) {
      const project = listProjects().find((p) => p.path === path);
      if (project) go({ kind: "project", project });
    },
    async addFolder() {
      // "Add folder…" is on the picker only: an open Session is never left for the dialog.
      if (place.kind !== "projects") return;
      const asked = place;
      const path = await projects.chooseFolder();
      const project = path === undefined ? undefined : projects.inspect(path);
      if (!project) return;
      const added = appData.addedFolders();
      if (!added.includes(project.path) && !projects.scan().some((p) => p.path === project.path)) {
        appData.setAddedFolders([...added, project.path]);
      }
      // Open the folder's home only if the owner is still where they asked from; else leave
      // them be, refreshing the picker if that is what shows.
      if (place === asked) go({ kind: "project", project });
      else if (place.kind === "projects") showProjects();
    },
    showProjectHome() {
      const project = currentProject();
      if (project) go({ kind: "project", project });
    },
    newSession() {
      if (place.kind !== "project") return;
      const { project } = place;
      const taken = appData.sessionIds(project.path).map(Number);
      const record: SessionRecord = {
        id: String(Math.max(0, ...taken.filter(Number.isFinite)) + 1),
        projectPath: project.path,
        state: "Talking",
        startedAt: clock.now(),
        playbook: PLAYBOOK,
        jobs: [],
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
      if (typeof change.muted === "boolean") mic.muted = change.muted;
      if (change.mode === "open" || change.mode === "hold-to-talk") mic.mode = change.mode;
      if (typeof change.holding === "boolean") mic.holding = change.holding;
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
    setDeepgramKey(key) {
      const trimmed = key.trim();
      if (trimmed === "") return;
      keys.setDeepgramKey(trimmed);
      changed();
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
function firstTurn(earlier: TranscriptEntry[], turn: string): string {
  const command = `/${STARTING_INTERVIEWER}`;
  if (earlier.length === 0) return `${command} ${turn}`;
  const lines = earlier.map(
    (entry) => `${entry.speaker === "owner" ? "Owner" : "Interviewer"}: ${entry.text}`,
  );
  return `${command} Continuing this Session. Its transcript so far:\n\n${lines.join("\n")}\n\nThe owner's turn now: ${turn}`;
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

function join(before: string, after: string): string {
  return before === "" ? after : after === "" ? before : `${before} ${after}`;
}
