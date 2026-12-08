import type { SessionAdapters, TurnEvent } from "./adapters";
import type { InterviewEntry, MicState, ViewModel, VoiceSettings } from "./view-model";

/** The mic controls the owner can change; `live` follows from them. */
export type MicChange = Partial<Omit<MicState, "live">>;

/**
 * The Session engine: every rule of a Session, behind this interface. The agent host
 * drives it with what the owner does and renders what it reports through `onViewModel`.
 */
export interface SessionEngine {
  /** The owner typed a turn and sent it. Blank turns are ignored. */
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

/** The voice front's starting settings, from the spec's Voice front decisions. */
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { holdMs: 1_500, eotThreshold: 0.7, keyterms: [] };

const MAX_HOLD_MS = 10_000;
/** "go ahead" as words of their own, and anything said after it in the same breath. */
const GO_AHEAD = /\bgo ahead\b.*$/is;

export function createSessionEngine(adapters: SessionAdapters): SessionEngine {
  const { clock, jobs, turnEvents, keys } = adapters;
  const entries: InterviewEntry[] = [];
  const listeners = new Set<(viewModel: ViewModel) => void>();
  let settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, keyterms: [] };
  const mic = { muted: false, mode: "open" as MicState["mode"], holding: false };

  // A spoken turn can run across several Flux turns: `held` is the words of those Flux
  // has ended while the hold runs, `speaking` the words of the Flux turn under way.
  let held = "";
  let speaking = "";
  let cancelHold: (() => void) | undefined;
  /** After "go ahead", Flux's own end of that turn is ignored. */
  let forced = false;

  const live = () => join(held, speaking);
  const micLive = () => !mic.muted && (mic.mode === "open" || mic.holding);

  const viewModel = (): ViewModel => ({
    interview: { entries: entries.map((entry) => ({ ...entry })), live: live() },
    voice: {
      settings: { ...settings, keyterms: [...settings.keyterms] },
      mic: { ...mic, live: micLive() },
      hasDeepgramKey: keys.hasDeepgramKey(),
    },
  });

  const changed = () => {
    for (const listener of listeners) listener(viewModel());
  };

  const stopHold = () => {
    cancelHold?.();
    cancelHold = undefined;
  };

  /** Typed and spoken turns alike end here. */
  const finishTurn = (text: string) => {
    const turn = text.trim();
    if (turn === "") return;
    entries.push({ id: `turn-${entries.length + 1}`, speaker: "owner", text: turn, at: clock.now() });
    jobs.sendTurn(turn);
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
        jobs.sendLiveWords(live());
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
  turnEvents.configure({ eotThreshold: settings.eotThreshold, keyterms: [...settings.keyterms] });

  return {
    typedTurn(text) {
      if (text.trim() === "") return;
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
      if (fluxChanged)
        turnEvents.configure({ eotThreshold: settings.eotThreshold, keyterms: [...settings.keyterms] });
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

function join(before: string, after: string): string {
  return before === "" ? after : after === "" ? before : `${before} ${after}`;
}
