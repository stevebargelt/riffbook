// What the renderer draws, and all it ever receives: plain data, never raw agent events.
// Text is data too: the renderer sets it as text, never as HTML.

export interface InterviewEntry {
  id: string;
  speaker: "owner" | "agent";
  text: string;
  /** Milliseconds since the epoch, from the engine's clock. */
  at: number;
}

/** The owner's voice settings, each applied live. */
export interface VoiceSettings {
  /** How long after Flux's `EndOfTurn` the turn ends, unless the owner goes on. */
  holdMs: number;
  /** Flux `eot_threshold`, 0.5 to 0.9. */
  eotThreshold: number;
  /** Project names and domain words, sent to Flux as `keyterm`s. */
  keyterms: string[];
}

export interface MicState {
  muted: boolean;
  /** Open: the mic listens all sitting. Hold-to-talk: only while the owner holds the key. */
  mode: "open" | "hold-to-talk";
  /** The owner is holding the talk key. */
  holding: boolean;
  /** Mic audio is going to speech-to-text now. */
  live: boolean;
}

export interface ViewModel {
  interview: {
    entries: InterviewEntry[];
    /** The words of the turn the owner is speaking now, before it ends; "" when none. */
    live: string;
  };
  voice: {
    settings: VoiceSettings;
    mic: MicState;
    /** Whether a Deepgram key is stored. The key itself never leaves the agent host. */
    hasDeepgramKey: boolean;
  };
}
