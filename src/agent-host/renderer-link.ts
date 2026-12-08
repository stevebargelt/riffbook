import type { SessionEngine } from "../engine/session-engine";
import type { ViewModel } from "../engine/view-model";

/** What the renderer may send the agent host. */
export type RendererMessage = { type: "typed-turn"; text: string };

/** What the agent host sends the renderer: only ever the view model. */
export type HostMessage = { type: "view-model"; viewModel: ViewModel };

/** One end of the MessagePort to the renderer, whatever kind of port it is. */
export interface RendererPort {
  send(message: HostMessage): void;
  onMessage(handler: (data: unknown) => void): void;
}

/**
 * Connects the renderer to the Session engine: its typed turns in, view models out.
 * Returns a function that stops sending view models, for when the port closes.
 */
export function linkRenderer(engine: SessionEngine, port: RendererPort): () => void {
  const sendViewModel = (viewModel: ViewModel) => port.send({ type: "view-model", viewModel });

  port.onMessage((data) => {
    if (isTypedTurn(data)) engine.typedTurn(data.text);
  });
  const unlink = engine.onViewModel(sendViewModel);
  sendViewModel(engine.viewModel());
  return unlink;
}

function isTypedTurn(data: unknown): data is RendererMessage {
  if (typeof data !== "object" || data === null) return false;
  const message = data as Record<string, unknown>;
  return message.type === "typed-turn" && typeof message.text === "string";
}
