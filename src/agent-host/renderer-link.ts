import type { SessionEngine } from "../engine/session-engine";
import type { ViewModel } from "../engine/view-model";

/** What the renderer may send the agent host: what the owner did. */
export type RendererMessage =
  | { type: "typed-turn"; text: string }
  | { type: "show-projects" }
  | { type: "pick-project"; path: string }
  | { type: "adopt-repo" }
  | { type: "confirm-adopt" }
  | { type: "new-project" }
  | { type: "name-new-project"; name: string; whatItIs: string }
  | { type: "create-new-project" }
  | { type: "show-project" }
  | { type: "new-session" }
  | { type: "open-session"; id: string };

/** What the agent host sends the renderer: only ever the view model. */
export type HostMessage = { type: "view-model"; viewModel: ViewModel };

/** One end of the MessagePort to the renderer, whatever kind of port it is. */
export interface RendererPort {
  send(message: HostMessage): void;
  onMessage(handler: (data: unknown) => void): void;
}

/**
 * Connects the renderer to the Session engine: what the owner does in, view models out.
 * Returns a function that stops sending view models, for when the port closes.
 */
export function linkRenderer(engine: SessionEngine, port: RendererPort): () => void {
  const sendViewModel = (viewModel: ViewModel) => port.send({ type: "view-model", viewModel });

  port.onMessage((data) => {
    const message = asRendererMessage(data);
    if (message) act(engine, message);
  });
  const unlink = engine.onViewModel(sendViewModel);
  sendViewModel(engine.viewModel());
  return unlink;
}

function act(engine: SessionEngine, message: RendererMessage): void {
  switch (message.type) {
    case "typed-turn":
      return engine.typedTurn(message.text);
    case "show-projects":
      return engine.showProjects();
    case "pick-project":
      return engine.pickProject(message.path);
    case "adopt-repo":
      return void engine.adoptRepo();
    case "confirm-adopt":
      return void engine.confirmAdopt();
    case "new-project":
      return engine.newProject();
    case "name-new-project":
      return engine.nameNewProject(message.name, message.whatItIs);
    case "create-new-project":
      return void engine.createNewProject();
    case "show-project":
      return engine.showProjectHome();
    case "new-session":
      return engine.newSession();
    case "open-session":
      return engine.openSession(message.id);
  }
}

/** The message, if it is one the renderer may send with the fields it needs; else undefined. */
function asRendererMessage(data: unknown): RendererMessage | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const message = data as Record<string, unknown>;
  const { text, path, id, name, whatItIs } = message;
  switch (message.type) {
    case "typed-turn":
      return typeof text === "string" ? { type: "typed-turn", text } : undefined;
    case "pick-project":
      return typeof path === "string" ? { type: "pick-project", path } : undefined;
    case "open-session":
      return typeof id === "string" ? { type: "open-session", id } : undefined;
    case "name-new-project":
      return typeof name === "string" && typeof whatItIs === "string"
        ? { type: "name-new-project", name, whatItIs }
        : undefined;
    case "show-projects":
    case "adopt-repo":
    case "confirm-adopt":
    case "new-project":
    case "create-new-project":
    case "show-project":
    case "new-session":
      return { type: message.type };
  }
  return undefined;
}
