import type { ProjectRef, SessionAdapters, SessionRecord } from "./adapters";
import type { Screen, SessionSummary, ViewModel } from "./view-model";

/** The one Playbook v1 has; every Session runs it. */
const PLAYBOOK = "Discovery";
const TITLE_LENGTH = 60;

/**
 * The Session engine: every rule of a Session, behind this interface. The agent host
 * drives it with what the owner does and renders what it reports through `onViewModel`.
 *
 * Riffbook opens on the Project picker. Picking a Project opens its home, which lists its
 * Sessions; from there the owner starts a Session or opens one. A Session belongs to the
 * Project it was started in for good, and is kept in app data with its transcript.
 */
export interface SessionEngine {
  /** Back to the Project picker, rescanning `~/code`. */
  showProjects(): void;
  /** Opens the home of a Project in the picker's list. Any other path is ignored. */
  pickProject(path: string): void;
  /** "Add folder…": asks the owner for a folder, adds it to the list and opens its home. */
  addFolder(): Promise<void>;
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
  | { kind: "session"; project: ProjectRef; record: SessionRecord };

export function createSessionEngine(adapters: SessionAdapters): SessionEngine {
  const { clock, jobs, projects, appData } = adapters;
  const listeners = new Set<(viewModel: ViewModel) => void>();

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

  const viewModel = (): ViewModel => ({ screen: structuredClone(screen()) });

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
      case "session":
        return {
          kind: "session",
          project: place.project,
          session: { ...summary(place.record), readOnly: place.record.state === "Done" },
          interview: { entries: place.record.transcript },
        };
    }
  };

  const go = (next: Place) => {
    place = next;
    changed();
  };

  const changed = () => {
    for (const listener of listeners) listener(viewModel());
  };

  const showProjects = () => go({ kind: "projects", projects: listProjects() });

  return {
    showProjects,
    pickProject(path) {
      const project = listProjects().find((p) => p.path === path);
      if (project) go({ kind: "project", project });
    },
    async addFolder() {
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
      go({ kind: "session", project, record });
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
      go({ kind: "session", project: place.project, record });
    },
    typedTurn(text) {
      if (place.kind !== "session" || place.record.state === "Done") return;
      const turn = text.trim();
      if (turn === "") return;
      const { record } = place;
      record.transcript.push({
        id: `turn-${record.transcript.length + 1}`,
        speaker: "owner",
        text: turn,
        at: clock.now(),
      });
      appData.saveSession(record);
      jobs.sendTurn(turn);
      changed();
    },
    viewModel,
    onViewModel(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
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
