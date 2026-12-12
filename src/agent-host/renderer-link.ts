import type { MicChange, SessionEngine } from "../engine/session-engine";
import type { SpeechMessage } from "./azure-speech";
import type { ViewModel, VoiceSettings } from "../engine/view-model";

/** What the renderer may send the agent host: what the owner did. */
export type RendererMessage =
  | { type: "typed-turn"; text: string }
  /** One 80 ms frame of 16 kHz mono linear16 mic audio. */
  | { type: "audio"; frame: ArrayBuffer }
  | { type: "mic"; change: MicChange }
  | { type: "settings"; change: Partial<VoiceSettings> }
  | { type: "deepgram-key"; key: string }
  | { type: "azure-key"; key: string; region: string }
  /** The renderer has played a line of the agent's voice to its end. */
  | { type: "speech-played"; line: number }
  /** Esc: the agent stops speaking; work goes on. */
  | { type: "hush" }
  /** Shift-Esc or Skip: hush and halt the Interviewer's turn. */
  | { type: "stop-turn" }
  /** Pause (true) or Play (false). */
  | { type: "pause"; paused: boolean }
  /** Mute for the agent's voice, apart from the mic's. */
  | { type: "voice-mute"; muted: boolean }
  | { type: "show-projects" }
  | { type: "pick-project"; path: string }
  | { type: "adopt-repo" }
  | { type: "confirm-adopt" }
  | { type: "new-project" }
  | { type: "name-new-project"; name: string; whatItIs: string }
  | { type: "create-new-project" }
  | { type: "show-project" }
  | { type: "new-session" }
  | { type: "open-session"; id: string }
  /** The owner clicked an on-screen confirm: file the Spec or Ticket it shows. */
  | { type: "confirm"; id: string }
  /** The owner turned an on-screen confirm down. */
  | { type: "decline"; id: string }
  /** The owner clicked a Web view tab: show the prototype whose Job has this purpose. */
  | { type: "show-prototype"; purpose: string }
  /** Pick, on or off. */
  | { type: "set-picking"; on: boolean }
  /** In pick mode, the owner clicked a Spec section or a Ticket. */
  | { type: "pick"; target: PickTarget }
  /** The owner took the chip off before speaking. */
  | { type: "drop-chip" };

/** What the renderer can pick: a Spec section, by heading, or a Ticket, by number. */
export type PickTarget = Parameters<SessionEngine["pick"]>[0];

/** What the agent host sends the renderer: the view model, and the agent's voice to play. */
export type HostMessage = { type: "view-model"; viewModel: ViewModel } | SpeechMessage;

/** The agent's voice: it plays through the renderer linked last, which reports each line played. */
export interface SpeechPlayer {
  /** Sends the voice to `play` until the returned function is called. */
  attach(play: (message: SpeechMessage) => void): () => void;
  played(line: number): void;
}

/** One end of the MessagePort to the renderer, whatever kind of port it is. */
export interface RendererPort {
  send(message: HostMessage): void;
  onMessage(handler: (data: unknown) => void): void;
}

/**
 * Connects the renderer to the Session engine: what the owner does in, view models out.
 * Returns a function that stops sending view models, for when the port closes.
 */
export function linkRenderer(engine: SessionEngine, speech: SpeechPlayer, port: RendererPort): () => void {
  const sendViewModel = (viewModel: ViewModel) => port.send({ type: "view-model", viewModel });

  port.onMessage((data) => {
    const message = asRendererMessage(data);
    if (message) act(engine, speech, message);
  });
  const unlink = engine.onViewModel(sendViewModel);
  const detach = speech.attach((message) => port.send(message));
  sendViewModel(engine.viewModel());
  return () => {
    unlink();
    detach();
  };
}

function act(engine: SessionEngine, speech: SpeechPlayer, message: RendererMessage): void {
  switch (message.type) {
    case "azure-key":
      return engine.setAzureSpeechKey(message.key, message.region);
    case "speech-played":
      return speech.played(message.line);
    case "typed-turn":
      return engine.typedTurn(message.text);
    case "audio":
      return engine.audio(message.frame);
    case "mic":
      return engine.setMic(message.change);
    case "settings":
      return engine.changeSettings(message.change);
    case "deepgram-key":
      return engine.setDeepgramKey(message.key);
    case "hush":
      return engine.hush();
    case "stop-turn":
      return engine.stopTurn();
    case "pause":
      return engine.setPaused(message.paused);
    case "voice-mute":
      return engine.setVoiceMuted(message.muted);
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
    case "confirm":
      return void engine.confirm(message.id);
    case "decline":
      return engine.decline(message.id);
    case "set-picking":
      return engine.setPicking(message.on);
    case "pick":
      return engine.pick(message.target);
    case "drop-chip":
      return engine.dropChip();
    case "show-prototype":
      return engine.showPrototype(message.purpose);
  }
}

/** The message, if it is one the renderer may send with the fields it needs; else undefined. */
function asRendererMessage(data: unknown): RendererMessage | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const message = data as Record<string, unknown>;
  const {
    text,
    path,
    id,
    frame,
    change,
    key,
    name,
    whatItIs,
    muted,
    paused,
    region,
    line,
    on,
    target,
    purpose,
  } = message;
  switch (message.type) {
    case "typed-turn":
      return typeof text === "string" ? { type: "typed-turn", text } : undefined;
    case "audio":
      return frame instanceof ArrayBuffer ? { type: "audio", frame } : undefined;
    case "mic":
      return isRecord(change) ? { type: "mic", change } : undefined;
    case "settings":
      // The engine checks each value; this only checks the shape.
      return isRecord(change) ? { type: "settings", change } : undefined;
    case "deepgram-key":
      return typeof key === "string" ? { type: "deepgram-key", key } : undefined;
    case "azure-key":
      return typeof key === "string" && typeof region === "string"
        ? { type: "azure-key", key, region }
        : undefined;
    case "speech-played":
      return typeof line === "number" ? { type: "speech-played", line } : undefined;
    case "voice-mute":
      return typeof muted === "boolean" ? { type: "voice-mute", muted } : undefined;
    case "pause":
      return typeof paused === "boolean" ? { type: "pause", paused } : undefined;
    case "pick-project":
      return typeof path === "string" ? { type: "pick-project", path } : undefined;
    case "set-picking":
      return typeof on === "boolean" ? { type: "set-picking", on } : undefined;
    case "pick":
      return asPickTarget(target) ? { type: "pick", target } : undefined;
    case "open-session":
    case "confirm":
    case "decline":
      return typeof id === "string" ? { type: message.type, id } : undefined;
    case "show-prototype":
      return typeof purpose === "string" ? { type: "show-prototype", purpose } : undefined;
    case "name-new-project":
      return typeof name === "string" && typeof whatItIs === "string"
        ? { type: "name-new-project", name, whatItIs }
        : undefined;
    case "hush":
    case "stop-turn":
    case "show-projects":
    case "adopt-repo":
    case "confirm-adopt":
    case "new-project":
    case "create-new-project":
    case "show-project":
    case "new-session":
    case "drop-chip":
      return { type: message.type };
  }
  return undefined;
}

function asPickTarget(value: unknown): value is PickTarget {
  if (!isRecord(value)) return false;
  if (value.kind === "spec-section")
    return Number.isInteger(value.index) && typeof value.heading === "string";
  if (value.kind === "ticket") return typeof value.number === "number";
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
