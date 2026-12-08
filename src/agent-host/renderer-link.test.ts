import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionEngine } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import { linkRenderer, type HostMessage } from "./renderer-link";

const emptyViewModel = {
  interview: { entries: [], live: "", notice: null },
  voice: {
    settings: { holdMs: 1_500, eotThreshold: 0.7, keyterms: [] },
    mic: { muted: false, mode: "open", holding: false, live: true },
    hasDeepgramKey: false,
  },
  work: { questions: { asked: [], queued: [] }, activity: "" },
};

// A real MessageChannel stands in for Electron's: the link only needs send and receive.
const open: MessagePort[] = [];
afterEach(() => {
  for (const port of open.splice(0)) port.close();
});

function setUp() {
  const { port1: hostSide, port2: rendererSide } = new MessageChannel();
  open.push(hostSide, rendererSide);
  const fakes = createFakeAdapters({ startAt: 0 });
  const engine = createSessionEngine(fakes.adapters);
  linkRenderer(engine, {
    send: (message) => hostSide.postMessage(message),
    onMessage: (handler) => hostSide.on("message", handler),
  });

  const received: HostMessage[] = [];
  const waiters: Array<() => void> = [];
  rendererSide.on("message", (message: HostMessage) => {
    received.push(message);
    waiters.splice(0).forEach((wake) => wake());
  });
  const nextMessages = (count: number) =>
    new Promise<HostMessage[]>((resolve) => {
      const check = () =>
        received.length >= count ? resolve(received.slice(0, count)) : waiters.push(check);
      check();
    });

  return { engine, fakes, rendererSide, received, nextMessages };
}

describe("agent host ↔ renderer link", () => {
  it("sends the renderer the current view model as soon as it links", async () => {
    const { engine, nextMessages } = setUp();

    const [first] = await nextMessages(1);

    expect(first).toEqual({ type: "view-model", viewModel: engine.viewModel() });
    expect(first).toEqual({ type: "view-model", viewModel: emptyViewModel });
  });

  it("passes mic audio from the renderer to speech-to-text", async () => {
    const { fakes, rendererSide, nextMessages } = setUp();
    await nextMessages(1);
    const frame = new Int16Array([1, -1, 2]).buffer;

    rendererSide.postMessage({ type: "audio", frame }, [frame]);
    rendererSide.postMessage({ type: "typed-turn", text: "flush" });
    await nextMessages(2);

    expect(fakes.turnEvents.audio.map((f) => [...new Int16Array(f)])).toEqual([[1, -1, 2]]);
  });

  it("routes mic, settings and key changes from the renderer to the Session engine", async () => {
    const { engine, fakes, rendererSide, nextMessages } = setUp();
    await nextMessages(1);

    rendererSide.postMessage({ type: "mic", change: { muted: true } });
    rendererSide.postMessage({ type: "settings", change: { holdMs: 900, eotThreshold: 0.8 } });
    rendererSide.postMessage({ type: "deepgram-key", key: "dg-key" });
    await nextMessages(4);

    expect(engine.viewModel().voice).toMatchObject({
      mic: { muted: true, live: false },
      settings: { holdMs: 900, eotThreshold: 0.8 },
      hasDeepgramKey: true,
    });
    expect(fakes.keys.deepgramKey).toBe("dg-key");
  });

  it("shows the renderer the live transcript as Flux sends words", async () => {
    const { fakes, nextMessages } = setUp();
    await nextMessages(1);

    fakes.turnEvents.emit({ type: "StartOfTurn" });
    fakes.turnEvents.emit({ type: "Update", transcript: "thinking aloud" });
    const [, second] = await nextMessages(2);

    expect(second!.viewModel.interview.live).toBe("thinking aloud");
  });

  it("routes a turn typed in the renderer through the Session engine and back as a view model", async () => {
    const { engine, rendererSide, nextMessages } = setUp();
    await nextMessages(1);

    rendererSide.postMessage({ type: "typed-turn", text: "Let's talk about sync" });
    const [, second] = await nextMessages(2);

    expect(second).toEqual({ type: "view-model", viewModel: engine.viewModel() });
    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual(["Let's talk about sync"]);
  });

  it("sends the renderer nothing but view models", async () => {
    const { rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "typed-turn", text: "one" });
    rendererSide.postMessage({ type: "typed-turn", text: "two" });
    const messages = await nextMessages(3);

    for (const message of messages) {
      expect(Object.keys(message).sort()).toEqual(["type", "viewModel"]);
      expect(message.type).toBe("view-model");
    }
  });

  it("stops sending view models once unlinked, as when a reloaded window's old port closes", () => {
    const engine = createSessionEngine(createFakeAdapters({ startAt: 0 }).adapters);
    const sent: HostMessage[] = [];
    const unlink = linkRenderer(engine, { send: (m) => sent.push(m), onMessage: () => {} });

    unlink();
    engine.typedTurn("after the reload");

    expect(sent).toHaveLength(1);
  });

  it("ignores messages that are not typed turns", async () => {
    const { engine, rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "something-else", text: "sneaky" });
    rendererSide.postMessage({ type: "typed-turn", text: 42 });
    rendererSide.postMessage("typed-turn");
    rendererSide.postMessage({ type: "audio", frame: "not audio" });
    rendererSide.postMessage({ type: "mic", change: null });
    rendererSide.postMessage({ type: "settings", change: [1] });
    rendererSide.postMessage({ type: "deepgram-key", key: 7 });
    rendererSide.postMessage({ type: "typed-turn", text: "real" });
    await nextMessages(2);

    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual(["real"]);
    expect(engine.viewModel().voice.hasDeepgramKey).toBe(false);
  });
});
