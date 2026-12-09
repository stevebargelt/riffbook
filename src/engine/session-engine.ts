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
} from "./adapters";
import { BAD_REPO_NAME, isRepoName } from "./repo-name";
import type { QuestionView, Screen, SessionSummary, ViewModel } from "./view-model";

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
 * open Session's first typed turn starts its Interviewer; leaving the Session closes it.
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
   * "New project…" on the picker: asks for the new repo's name. From its confirm, goes back to
   * the name, keeping it. Ignored on any other screen.
   */
  newProject(): void;
  /** Names the new Project; a good name that is free under `~/code` brings up the on-screen confirm. */
  nameNewProject(name: string): void;
  /**
   * The on-screen confirm, clicked: creates the public GitHub repo, its clone in `~/code` and its
   * pointer line in home's `AGENTS.md`, then opens the new Project's home. Only from the confirm;
   * never by voice.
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
  /** A copy of what the panes should show now. */
  viewModel(): ViewModel;
  /** Calls `listener` with the new view model after each change, until unsubscribed. */
  onViewModel(listener: (viewModel: ViewModel) => void): () => void;
}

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
  const { clock, jobs, projects, appData } = adapters;
  const listeners = new Set<(viewModel: ViewModel) => void>();
  let questionSeq = 0;
  let jobSeq = 0;

  /** The apps in home's `AGENTS.md`, once each, by name. */
  const listProjects = (): ProjectRef[] => {
    const found = new Map<string, ProjectRef>();
    for (const project of projects.apps()) if (!found.has(project.path)) found.set(project.path, project);
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  };

  let place: Place = { kind: "projects", projects: listProjects() };

  const currentProject = (): ProjectRef | undefined => ("project" in place ? place.project : undefined);

  const viewModel = (): ViewModel => ({ screen: structuredClone(screen()) });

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
      case "new-project":
      case "adopt":
        return place;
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
          interview: { entries: record.transcript, notice: sitting.notice },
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

  /** Leaving an open Session ends its sitting: its Interviewer is closed, and heard no more. */
  const go = (next: Place) => {
    if (place.kind === "session") {
      place.sitting.interviewer?.job.close();
      place.sitting.interviewer = null;
    }
    place = next;
    changed();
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

  /** While "New project…" creates or "Adopt repo…" adopts, the owner waits on its confirm, to see how it ends. */
  const creatingProject = () =>
    (place.kind === "new-project" && place.creating) || (place.kind === "adopt" && place.adopting);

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
        go({ kind: "new-project", name: "", confirm: null, creating: false, error: null });
      } else if (place.kind === "new-project" && !place.creating) {
        go({ ...place, confirm: null, error: null });
      }
    },
    nameNewProject(text) {
      if (place.kind !== "new-project" || place.creating) return;
      const name = text.trim();
      const path = projects.newProjectPath(name);
      const error = !isRepoName(name)
        ? BAD_REPO_NAME
        : projects.inspect(path) || projects.apps().some((p) => p.path === path)
          ? `~/code/${name} already exists.`
          : null;
      go({ kind: "new-project", name, confirm: error ? null : { path }, creating: false, error });
    },
    async createNewProject() {
      if (place.kind !== "new-project" || !place.confirm || place.creating) return;
      const { name } = place;
      const creating: NewProject = { ...place, creating: true, error: null };
      go(creating);
      let project: ProjectRef;
      try {
        project = await projects.create(name);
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
      if (place.kind !== "session" || place.record.state === "Done") return;
      const turn = text.trim();
      if (turn === "") return;
      const { record, sitting } = place;
      const earlier = [...record.transcript];
      say(record, "owner", turn);
      sitting.notice = null;
      sitting.owed = true;
      askNext(record, sitting);
      if (sitting.interviewer) sitting.interviewer.job.sendTurn(turn);
      else startInterviewer(record, sitting).sendTurn(firstTurn(earlier, turn));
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
