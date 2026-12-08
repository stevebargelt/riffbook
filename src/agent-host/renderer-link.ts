import type { MicChange, SessionEngine } from "../engine/session-engine";
import type { ViewModel, VoiceSettings } from "../engine/view-model";

/** What the renderer may send the agent host. */
export type RendererMessage =
  | { type: "typed-turn"; text: string }
  /** One 80 ms frame of 16 kHz mono linear16 mic audio. */
  | { type: "audio"; frame: ArrayBuffer }
  | { type: "mic"; change: MicChange }
  | { type: "settings"; change: Partial<VoiceSettings> }
  | { type: "deepgram-key"; key: string };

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
    if (typeof data !== "object" || data === null) return;
    const message = data as Record<string, unknown>;
    switch (message.type) {
      case "typed-turn":
        if (typeof message.text === "string") engine.typedTurn(message.text);
        return;
      case "audio":
        if (message.frame instanceof ArrayBuffer) engine.audio(message.frame);
        return;
      case "mic":
        if (isRecord(message.change)) engine.setMic(message.change as MicChange);
        return;
      case "settings":
        // The engine checks each value; this only checks the shape.
        if (isRecord(message.change)) engine.changeSettings(message.change as Partial<VoiceSettings>);
        return;
      case "deepgram-key":
        if (typeof message.key === "string") engine.setDeepgramKey(message.key);
        return;
    }
  });
  const unlink = engine.onViewModel(sendViewModel);
  sendViewModel(engine.viewModel());
  return unlink;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
