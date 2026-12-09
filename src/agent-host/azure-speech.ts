// The real text-to-speech adapter: Azure AI Speech, a neural voice as 16 kHz mono PCM,
// streamed. The agent host has no speakers, so the audio goes to the renderer, which plays
// it and says when a line has been heard. ElevenLabs is the documented swap: another
// adapter with this same `Speech` interface, streaming `pcm_16000` the same way.
//
// Azure's REST endpoint gives no word-boundary timings, so how much of a cut line was heard
// comes from the playback position: the time since its first audio went out, against the
// line's length in audio.

import type { Speech } from "../engine/adapters";

/** The neural voice Riffbook speaks with. */
export const AZURE_VOICE = "en-US-AvaMultilingualNeural";
/** 16 kHz, 16-bit mono: 32 bytes of audio per millisecond. */
const BYTES_PER_MS = 32;
/** How fast a neural voice speaks, for a line whose audio has not all arrived: about 15 characters a second. */
const CHARS_PER_MS = 0.015;

/** What the adapter sends the renderer to play. */
export type SpeechMessage =
  /** A piece of a line's audio: 16 kHz mono linear16, a whole number of samples. */
  | { type: "speech-audio"; line: number; pcm: ArrayBuffer }
  /** All of the line's audio has been sent: the renderer says `speech-played` once it has played it. */
  | { type: "speech-end"; line: number }
  /** Play the soft thinking cue until the next line or stop. */
  | { type: "speech-cue" }
  /** Stop playing at once and drop whatever audio is waiting. */
  | { type: "speech-stop" };

/** The owner's Azure Speech key and its region (such as `eastus`). */
export interface AzureKey {
  key: string;
  region: string;
}

export interface AzureSpeechWorld {
  /** The network, for Azure's text-to-speech endpoint. */
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
  ) => Promise<{
    ok: boolean;
    status: number;
    body: AsyncIterable<Uint8Array> | null;
  }>;
  /** The stored key, or undefined before the owner has entered one. */
  azureKey(): AzureKey | undefined;
  now(): number;
  log(message: string): void;
}

/**
 * `Speech`, played through the renderer attached last. With none attached, a line counts as
 * heard once its audio has all gone, so the next one is not held up.
 */
export interface AzureSpeech extends Speech {
  /**
   * Sends the voice to `play` from now on, until the returned function is called. A renderer
   * attaching or going (a reload) ends the line under way as heard, since its `speech-played`
   * may never come, and starts a cue that was playing again on the new one.
   */
  attach(play: (message: SpeechMessage) => void): () => void;
  /** The renderer has played the line to its end. */
  played(line: number): void;
}

export function azureTtsUrl(region: string): string {
  return `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

export function ssml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
  return `<speak version="1.0" xml:lang="en-US"><voice name="${AZURE_VOICE}">${escaped}</voice></speak>`;
}

interface Line {
  id: number;
  text: string;
  done: () => void;
  abort: AbortController;
  /** When its first audio went to the renderer. */
  startedAt: number | null;
  bytes: number;
  ended: boolean;
}

export function azureSpeech(world: AzureSpeechWorld): AzureSpeech {
  let seq = 0;
  let current: Line | null = null;
  let cueing = false;
  let play: ((message: SpeechMessage) => void) | undefined;

  const send = (message: SpeechMessage) => {
    if (play) play(message);
    else if (message.type === "speech-end") played(message.line);
  };

  const played = (id: number) => {
    const line = current;
    if (!line || line.id !== id || !line.ended) return;
    current = null;
    line.done();
  };

  const rendererChanged = () => {
    const line = current;
    if (line) {
      current = null;
      line.abort.abort();
      line.done();
    }
    if (cueing) send({ type: "speech-cue" });
  };

  /** Stops the line playing, if any, so its `done` never comes; returns it. */
  const halt = (): Line | null => {
    const line = current;
    current = null;
    line?.abort.abort();
    if (line || cueing) send({ type: "speech-stop" });
    cueing = false;
    return line;
  };

  /** Ends a line that cannot be heard (no key, Azure failed): shown, never spoken. */
  const unheard = (line: Line) => {
    if (current !== line) return;
    current = null;
    line.done();
  };

  const stream = async (line: Line, azure: AzureKey) => {
    try {
      const response = await world.fetch(azureTtsUrl(azure.region), {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": azure.key,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": "raw-16khz-16bit-mono-pcm",
          "User-Agent": "riffbook",
        },
        body: ssml(line.text),
        signal: line.abort.signal,
      });
      if (!response.ok || !response.body) {
        world.log(`Azure Speech answered ${response.status}: the line is shown, not spoken.`);
        return unheard(line);
      }
      // A sample is two bytes; a piece can end halfway through one.
      let odd: Uint8Array | null = null;
      for await (const piece of response.body) {
        if (current !== line) return;
        const bytes: Uint8Array = odd ? concat(odd, piece) : piece;
        const whole = bytes.length - (bytes.length % 2);
        odd = whole < bytes.length ? bytes.slice(whole) : null;
        if (whole === 0) continue;
        line.startedAt ??= world.now();
        line.bytes += whole;
        send({ type: "speech-audio", line: line.id, pcm: bytes.slice(0, whole).buffer });
      }
      if (current !== line) return;
      line.ended = true;
      if (line.bytes === 0) return unheard(line);
      send({ type: "speech-end", line: line.id });
    } catch (error) {
      if (current !== line) return;
      world.log(`Azure Speech failed: ${error instanceof Error ? error.message : String(error)}`);
      unheard(line);
    }
  };

  return {
    speak(text, done) {
      halt();
      const line: Line = {
        id: ++seq,
        text,
        done,
        abort: new AbortController(),
        startedAt: null,
        bytes: 0,
        ended: false,
      };
      current = line;
      const azure = world.azureKey();
      if (!azure) {
        // `done` comes after `speak` returns, as it does for a line that is heard.
        queueMicrotask(() => unheard(line));
        return;
      }
      void stream(line, azure);
    },
    thinkingCue() {
      halt();
      cueing = true;
      send({ type: "speech-cue" });
    },
    stop() {
      const line = halt();
      if (!line || line.startedAt === null) return 0;
      const heardMs = world.now() - line.startedAt;
      const audioMs = line.bytes / BYTES_PER_MS;
      const lineMs = line.ended ? audioMs : Math.max(audioMs, line.text.length / CHARS_PER_MS);
      return Math.round(line.text.length * Math.min(1, Math.max(0, heardMs / lineMs)));
    },
    attach(next) {
      play = next;
      rendererChanged();
      return () => {
        if (play !== next) return;
        play = undefined;
        rendererChanged();
      };
    },
    played,
  };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const joined = new Uint8Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  return joined;
}
