// Draws the screens from the view model the agent host sends, and sends what the owner does
// back. It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type { Screen, SessionSummary, ViewModel } from "../engine/view-model";
import { ENGINE_PORT } from "../shared/ports";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const crumbs = byId<HTMLElement>("crumbs");
const screens = {
  projects: byId<HTMLElement>("projects-screen"),
  project: byId<HTMLElement>("project-screen"),
  session: byId<HTMLElement>("session-screen"),
};
const projectList = byId<HTMLUListElement>("project-list");
const projectName = byId<HTMLHeadingElement>("project-name");
const sessionList = byId<HTMLUListElement>("session-list");
const noSessions = byId<HTMLParagraphElement>("no-sessions");
const transcript = byId<HTMLOListElement>("transcript");
const form = byId<HTMLFormElement>("turn-form");
const textBox = byId<HTMLTextAreaElement>("turn-text");
const sendButton = form.querySelector("button") as HTMLButtonElement;

let engine: MessagePort | undefined;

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
    case "session":
      return renderSession(screen);
  }
}

/** `Projects › Project › Session`: each crumb but the last goes back to its screen. */
function renderCrumbs(screen: Screen): void {
  const parts: Array<[string, RendererMessage]> = [["Projects", { type: "show-projects" }]];
  if (screen.kind !== "projects") parts.push([screen.project.name, { type: "show-project" }]);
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
}

function sendTurn(): void {
  const text = textBox.value;
  if (!engine || text.trim() === "") return;
  send({ type: "typed-turn", text });
  textBox.value = "";
}

byId<HTMLButtonElement>("add-folder").addEventListener("click", () => send({ type: "add-folder" }));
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
