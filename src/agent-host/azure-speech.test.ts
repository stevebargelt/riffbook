import { describe, expect, it } from "vitest";
import { promised } from "../shared/promised";
import { AZURE_VOICE, azureSpeech, type AzureKey, type SpeechMessage } from "./azure-speech";

/** A response body the test feeds piece by piece, as Azure streams it. */
class StubBody implements AsyncIterable<Uint8Array> {
  private pieces: Array<Uint8Array | null> = [];
  private wake: (() => void) | null = null;

  push(piece: Uint8Array | null): void {
    this.pieces.push(piece);
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    for (;;) {
      while (this.pieces.length === 0) await new Promise<void>((wake) => (this.wake = wake));
      const piece = this.pieces.shift()!;
      if (piece === null) return;
      yield piece;
    }
  }
}

/** Lets the adapter's promises run until `holds` is true: no timer, only the event the test waits on. */
async function until(holds: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1_000 && !holds(); turn++) await Promise.resolve();
  expect(holds()).toBe(true);
}

/** Azure's endpoint, the network boundary: it records each request and answers with a stub body. */
function setUp(key: AzureKey | null = { key: "az-key", region: "eastus" }) {
  const requests: Array<{ url: string; headers: Record<string, string>; body: string; signal: AbortSignal }> =
    [];
  const bodies: StubBody[] = [];
  const played: SpeechMessage[] = [];
  const logs: string[] = [];
  let time = 0;
  let status = 200;
  const speech = azureSpeech({
    fetch: (url, init) =>
      promised(() => {
        requests.push({ url, ...init });
        const body = new StubBody();
        bodies.push(body);
        return { ok: status === 200, status, body };
      }),
    azureKey: () => key ?? undefined,
    now: () => time,
    log: (message) => logs.push(message),
  });
  speech.attach((message) => played.push(message));
  return {
    speech,
    requests,
    bodies,
    played,
    logs,
    advance: (ms: number) => (time += ms),
    answer: (code: number) => (status = code),
  };
}

const pcm = (bytes: number) => new Uint8Array(bytes).fill(1);

describe("Azure AI Speech", () => {
  it("asks Azure for the line as 16 kHz mono PCM in a neural voice, the text escaped", async () => {
    const { speech, requests } = setUp();

    speech.speak("Web <or> native? I'd say web & fast.", () => {});
    await until(() => requests.length > 0);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://eastus.tts.speech.microsoft.com/cognitiveservices/v1");
    expect(requests[0]!.headers).toMatchObject({
      "Ocp-Apim-Subscription-Key": "az-key",
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "raw-16khz-16bit-mono-pcm",
    });
    expect(requests[0]!.body).toBe(
      `<speak version="1.0" xml:lang="en-US"><voice name="${AZURE_VOICE}">Web &lt;or&gt; native? I&apos;d say web &amp; fast.</voice></speak>`,
    );
  });

  it("streams the audio to the renderer in whole samples, and the line is done once it has been played", async () => {
    const { speech, bodies, played } = setUp();
    let done = 0;
    speech.speak("Who waters them now?", () => done++);
    await until(() => bodies.length > 0);

    bodies[0]!.push(pcm(3));
    bodies[0]!.push(pcm(5));
    bodies[0]!.push(null);
    await until(() => played.at(-1)?.type === "speech-end");

    expect(played.map((m) => (m.type === "speech-audio" ? m.pcm.byteLength : m.type))).toEqual([
      2,
      6,
      "speech-end",
    ]);
    expect(done).toBe(0);
    speech.played(1);
    expect(done).toBe(1);
  });

  it("stops at once, drops the rest, never calls done, and says how much was heard from the playback position", async () => {
    const { speech, bodies, played, requests, advance } = setUp();
    let done = 0;
    const text = "Should the reminder come every morning?"; // 39 characters
    speech.speak(text, () => done++);
    await until(() => bodies.length > 0);
    bodies[0]!.push(pcm(32 * 2_000)); // 2 s of audio
    bodies[0]!.push(null);
    await until(() => played.at(-1)?.type === "speech-end");

    advance(1_000);
    const heard = speech.stop();

    expect(heard).toBe(Math.round(text.length / 2));
    expect(played.at(-1)).toEqual({ type: "speech-stop" });
    expect(requests[0]!.signal.aborted).toBe(true);
    speech.played(1);
    expect(done).toBe(0);
  });

  it("plays the thinking cue, and a new line stops it", () => {
    const { speech, played } = setUp();

    speech.thinkingCue();
    speech.speak("Web first.", () => {});

    expect(played).toEqual([{ type: "speech-cue" }, { type: "speech-stop" }]);
  });

  it("with no key, shows the line without speaking it: done comes at once", async () => {
    const { speech, requests } = setUp(null);
    let done = 0;

    speech.speak("Who waters them now?", () => done++);
    expect(done).toBe(0);
    await until(() => done === 1);

    expect(requests).toEqual([]);
  });

  it("when Azure refuses, logs why and lets the line go, so the next one is not held up", async () => {
    const { speech, logs, answer } = setUp();
    answer(401);
    let done = 0;

    speech.speak("Who waters them now?", () => done++);
    await until(() => done === 1);

    expect(logs[0]).toContain("401");
  });

  it("when a reload's new window attaches before the old one goes, the line under way counts as heard", async () => {
    const { speech, bodies, played } = setUp();
    let done = 0;
    speech.speak("Who waters them now?", () => done++);
    await until(() => bodies.length > 0);
    bodies[0]!.push(pcm(64));
    bodies[0]!.push(null);
    await until(() => played.at(-1)?.type === "speech-end");

    // The old window took the whole line but will never say `speech-played`.
    const fresh: SpeechMessage[] = [];
    speech.attach((message) => fresh.push(message));

    expect(done).toBe(1);
    speech.played(1);
    expect(done).toBe(1);
  });

  it("when the window goes mid-line, the line counts as heard; a cue starts again on the next window", () => {
    const { speech } = setUp();
    const window: SpeechMessage[] = [];
    const detach = speech.attach((message) => window.push(message));
    let done = 0;
    speech.speak("Who waters them now?", () => done++);

    detach();
    expect(done).toBe(1);

    speech.thinkingCue();
    const next: SpeechMessage[] = [];
    speech.attach((message) => next.push(message));
    expect(next).toEqual([{ type: "speech-cue" }]);
  });

  it("with no window attached, a line counts as heard once all its audio has gone", async () => {
    const { speech, bodies } = setUp();
    const detach = speech.attach(() => {});
    detach();
    let done = 0;
    speech.speak("Who waters them now?", () => done++);
    await until(() => bodies.length > 0);
    bodies[0]!.push(pcm(64));
    expect(done).toBe(0);
    bodies[0]!.push(null);

    await until(() => done === 1);
  });
});
