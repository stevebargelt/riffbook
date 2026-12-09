// Draws the screens from the view model the agent host sends, and sends what the owner does
// back. It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type { JobView, QuestionView, Screen, SessionSummary, ViewModel } from "../engine/view-model";
import { ENGINE_PORT } from "../shared/ports";

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const crumbs = byId("crumbs");
const screens = {
  projects: byId("projects-screen"),
  project: byId("project-screen"),
  "new-project": byId("new-project-screen"),
  adopt: byId("adopt-screen"),
  session: byId("session-screen"),
};
const projectList = byId<HTMLUListElement>("project-list");
const projectName = byId<HTMLHeadingElement>("project-name");
const sessionList = byId<HTMLUListElement>("session-list");
const noSessions = byId<HTMLParagraphElement>("no-sessions");
const transcript = byId<HTMLOListElement>("transcript");
const form = byId<HTMLFormElement>("turn-form");
const textBox = byId<HTMLTextAreaElement>("turn-text");
const sendButton = form.querySelector("button") as HTMLButtonElement;
const notice = byId<HTMLParagraphElement>("notice");
const newProjectForm = byId<HTMLFormElement>("new-project-form");
const newProjectName = byId<HTMLInputElement>("new-project-name");
const newProjectWhat = byId<HTMLInputElement>("new-project-what");
const createButton = byId<HTMLButtonElement>("new-project-create");
const changeNameButton = byId<HTMLButtonElement>("new-project-back");
const tabs = [
  { tab: byId("tab-questions"), panel: byId("questions") },
  { tab: byId("tab-decisions"), panel: byId("decisions") },
  { tab: byId("tab-activity"), panel: byId("activity") },
];

let engine: MessagePort | undefined;
/** The folder on the adopt screen, for its "Open the Project" button. */
let adoptPath = "";
/** The kind of screen last drawn, to tell arriving on a screen from redrawing it. */
let shown: Screen["kind"] | undefined;

const send = (message: RendererMessage) => engine?.postMessage(message);

window.addEventListener("message", (event) => {
  if (event.source !== window || event.data !== ENGINE_PORT) return;
  const [port] = event.ports;
  if (!port) return;
  engine?.close();
  engine = port;
  port.onmessage = (message: MessageEvent<HostMessage>) => {
    if (message.data.type === "view-model") render(message.data.viewModel);
  };
});

function render({ screen }: ViewModel): void {
  for (const [kind, element] of Object.entries(screens)) element.hidden = kind !== screen.kind;
  renderCrumbs(screen);
  const arrived = shown !== screen.kind;
  shown = screen.kind;
  switch (screen.kind) {
    case "projects":
      return projectList.replaceChildren(
        ...screen.projects.map((project) =>
          listButton(project.name, project.path, { type: "pick-project", path: project.path }),
        ),
      );
    case "project":
      projectName.textContent = screen.project.name;
      noSessions.hidden = screen.sessions.length > 0;
      return sessionList.replaceChildren(...screen.sessions.map(sessionRow));
    case "new-project":
      return renderNewProject(screen, arrived);
    case "adopt":
      return renderAdopt(screen);
    case "session":
      return renderSession(screen);
  }
}

/** `Projects › Project › Session`: each crumb but the last goes back to its screen. */
function renderCrumbs(screen: Screen): void {
  const parts: Array<[string, RendererMessage]> = [["Projects", { type: "show-projects" }]];
  if (screen.kind === "new-project") parts.push(["New project", { type: "new-project" }]);
  if (screen.kind === "adopt") parts.push(["Adopt repo", { type: "show-projects" }]);
  if (screen.kind === "project" || screen.kind === "session") {
    parts.push([screen.project.name, { type: "show-project" }]);
  }
  if (screen.kind === "session") parts.push([sessionLabel(screen.session), { type: "show-project" }]);
  crumbs.replaceChildren(
    ...parts.flatMap(([label, message], index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.disabled = index === parts.length - 1;
      button.addEventListener("click", () => send(message));
      if (index === 0) return [button];
      const separator = document.createElement("span");
      separator.textContent = "›";
      return [separator, button];
    }),
  );
}

function sessionRow(session: SessionSummary): HTMLLIElement {
  const item = listButton(session.title, sessionLabel(session), { type: "open-session", id: session.id });
  const state = document.createElement("span");
  state.className = `state ${session.state}`;
  state.textContent = `${session.state} · ${session.state === "Done" ? "Read" : "Continue"}`;
  item.querySelector("button")!.append(state);
  return item;
}

function listButton(label: string, detail: string, message: RendererMessage): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  const name = document.createElement("span");
  name.textContent = label;
  const extra = document.createElement("span");
  extra.className = "detail";
  extra.textContent = detail;
  button.append(name, extra);
  button.addEventListener("click", () => send(message));
  item.append(button);
  return item;
}

function sessionLabel(session: SessionSummary): string {
  return `Session ${new Date(session.startedAt).toLocaleString()}`;
}

/**
 * The name and what it is, then the on-screen confirm of what one click creates. Nothing is
 * created by voice.
 */
function renderNewProject(screen: Extract<Screen, { kind: "new-project" }>, arrived: boolean): void {
  const named = screen.confirm !== null;
  // While the owner is typing, their text stays; otherwise the box shows the engine's name.
  if (arrived || named || screen.creating) {
    newProjectName.value = screen.name;
    newProjectWhat.value = screen.whatItIs;
  }
  newProjectName.disabled = newProjectWhat.disabled = named || screen.creating;
  byId("new-project-next").hidden = named;
  const error = byId("new-project-error");
  error.hidden = screen.error === null;
  error.textContent = screen.error ?? "";
  byId("new-project-confirm").hidden = !named;
  byId("confirm-name").textContent = screen.name;
  byId("confirm-what").textContent = screen.confirm?.whatItIs ?? "";
  byId("confirm-path").textContent = screen.confirm?.path ?? "";
  createButton.disabled = changeNameButton.disabled = screen.creating;
  createButton.textContent = screen.creating ? "Creating…" : "Create public repo";
  if (arrived) newProjectName.focus();
}

/** The adopt confirm, then the installer's pull request and the owner's checklist. Nothing is adopted by voice. */
function renderAdopt(screen: Extract<Screen, { kind: "adopt" }>): void {
  adoptPath = screen.project.path;
  byId("adopt-name").textContent = screen.project.name;
  byId("adopt-path").textContent = screen.project.path;
  const error = byId("adopt-error");
  error.hidden = screen.error === null;
  error.textContent = screen.error ?? "";
  byId("adopt-confirm").hidden = screen.remote === null || screen.adopted !== null;
  byId("adopt-remote").textContent = screen.remote ?? "";
  const go = byId<HTMLButtonElement>("adopt-go");
  go.disabled = screen.adopting;
  go.textContent = screen.adopting ? "Adopting…" : "Adopt repo";
  const { adopted } = screen;
  byId("adopt-done").hidden = adopted === null;
  byId("adopt-pr-line").hidden = !adopted?.prUrl;
  byId("adopt-no-pr").hidden = !adopted || adopted.prUrl !== null;
  byId("adopt-pr").textContent = adopted?.prUrl ?? "";
  byId("adopt-checklist").replaceChildren(
    ...(adopted?.checklist ?? []).map((item) => {
      const li = document.createElement("li");
      li.textContent = item;
      return li;
    }),
  );
  byId("adopt-output").textContent = adopted?.output ?? "";
}

function renderSession(screen: Extract<Screen, { kind: "session" }>): void {
  const atBottom = transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 4;
  transcript.replaceChildren(
    ...screen.interview.entries.map((entry) => {
      const item = document.createElement("li");
      item.className = `entry ${entry.speaker}`;
      item.textContent = entry.text;
      return item;
    }),
  );
  if (atBottom) transcript.scrollTop = transcript.scrollHeight;
  textBox.disabled = sendButton.disabled = screen.session.readOnly;
  textBox.placeholder = screen.session.readOnly
    ? "This Session is Done: its transcript can be read, not added to."
    : "Type a turn… (Enter sends, Shift-Enter for a new line)";

  notice.hidden = screen.interview.notice === null;
  notice.textContent = screen.interview.notice ?? "";

  const { asked, queued } = screen.work.questions;
  byId("asked").replaceChildren(...asked.map(questionItem));
  byId("queued").replaceChildren(...queued.map(questionItem));
  byId("asked-head").hidden = asked.length === 0;
  byId("queued-head").hidden = queued.length === 0;
  byId("questions-empty").hidden = asked.length + queued.length > 0;
  byId("question-count").textContent = queued.length > 0 ? String(queued.length) : "";
  const { decisions, activity } = screen.work;
  byId("decisions-empty").hidden = decisions.length > 0;
  byId("decision-list").replaceChildren(
    ...decisions.map((decision) => {
      const item = document.createElement("li");
      item.textContent = decision.text;
      return item;
    }),
  );
  byId("job-list").replaceChildren(...activity.map(jobItem));
}

const ROLE_NAMES: Record<JobView["role"], string> = {
  interviewer: "Interviewer",
  background: "Background",
  conductor: "Conductor",
};

/** One Job as the Activity tab shows it: role, Skill and purpose, what happened, its text. */
function jobItem(job: JobView): HTMLLIElement {
  const item = document.createElement("li");
  item.className = `job ${job.status}`;
  const head = document.createElement("p");
  head.className = "job-head";
  const skill = job.skill ? ` · ${job.skill}` : "";
  head.textContent = `${ROLE_NAMES[job.role]}${skill} · ${job.purpose} (${job.status})`;
  const events = document.createElement("ul");
  events.className = "job-events";
  events.replaceChildren(
    ...job.events.map((event) => {
      const line = document.createElement("li");
      line.textContent = event;
      return line;
    }),
  );
  const text = document.createElement("pre");
  text.className = "activity";
  text.textContent = job.text;
  item.append(head, events, text);
  return item;
}

/** One question as the Questions tab shows it: tag, what is asked, recommended answer, long form. */
function questionItem(question: QuestionView): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "question";
  const tag = document.createElement("span");
  tag.className = `tag ${question.tag}`;
  tag.textContent = question.tag;
  const spoken = document.createElement("span");
  spoken.textContent = question.spoken;
  const recommended = document.createElement("p");
  recommended.className = "recommended";
  recommended.textContent = `Recommended: ${question.recommended}`;
  const longForm = document.createElement("p");
  longForm.className = "long-form";
  longForm.textContent = question.longForm;
  item.append(tag, spoken, recommended, longForm);
  return item;
}

for (const { tab, panel } of tabs) {
  tab.addEventListener("click", () => {
    for (const other of tabs) {
      other.tab.setAttribute("aria-selected", String(other.tab === tab));
      other.panel.hidden = other.panel !== panel;
    }
  });
}

function sendTurn(): void {
  const text = textBox.value;
  if (!engine || text.trim() === "") return;
  send({ type: "typed-turn", text });
  textBox.value = "";
}

byId<HTMLButtonElement>("adopt-repo").addEventListener("click", () => send({ type: "adopt-repo" }));
byId<HTMLButtonElement>("adopt-go").addEventListener("click", () => send({ type: "confirm-adopt" }));
byId<HTMLButtonElement>("adopt-open").addEventListener("click", () =>
  send({ type: "pick-project", path: adoptPath }),
);
byId<HTMLButtonElement>("new-project").addEventListener("click", () => send({ type: "new-project" }));
newProjectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  send({ type: "name-new-project", name: newProjectName.value, whatItIs: newProjectWhat.value });
});
createButton.addEventListener("click", () => send({ type: "create-new-project" }));
changeNameButton.addEventListener("click", () => send({ type: "new-project" }));
byId<HTMLButtonElement>("new-session").addEventListener("click", () => send({ type: "new-session" }));

form.addEventListener("submit", (event) => {
  event.preventDefault();
  sendTurn();
});

textBox.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendTurn();
  }
});
