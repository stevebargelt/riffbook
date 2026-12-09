import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine, type SessionEngine } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import { linkRenderer, type HostMessage } from "./renderer-link";

/** A just-started Session, as the open Session's screen shows it. */
const emptySession = {
  kind: "session",
  interview: { entries: [], live: "", notice: null },
  work: { questions: { asked: [], queued: [] }, activity: [], decisions: [], interviewer: null },
};

// A real MessageChannel stands in for Electron's: the link only needs send and receive.
const open: MessagePort[] = [];
afterEach(() => {
  for (const port of open.splice(0)) port.close();
});

const RECIPES = "/Users/owner/code/recipes";

/** An engine with one repo under ~/code, a Session already open in it. */
function openEngine() {
  const fakes = createFakeAdapters({ startAt: 0 });
  fakes.projects.repos = [RECIPES];
  const engine = createSessionEngine(fakes.adapters, parsePlaybook(discovery));
  engine.pickProject(RECIPES);
  engine.newSession();
  return { engine, fakes };
}

const texts = (engine: SessionEngine) => {
  const screen = engine.viewModel().screen;
  return screen.kind === "session" ? screen.interview.entries.map((e) => e.text) : [];
};

function setUp() {
  const { port1: hostSide, port2: rendererSide } = new MessageChannel();
  open.push(hostSide, rendererSide);
  const { engine, fakes } = openEngine();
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
    expect(engine.viewModel().screen).toMatchObject(emptySession);
    expect(engine.viewModel().voice).toEqual({
      settings: { holdMs: 1_500, eotThreshold: 0.7, keyterms: [] },
      mic: { muted: false, mode: "open", holding: false, live: true },
      hasDeepgramKey: false,
      speech: { muted: false, speaking: false },
    });
  });

  it("routes Hush, Stop and the voice's Mute from the renderer to the Session engine", async () => {
    const { engine, fakes, rendererSide, nextMessages } = setUp();
    await nextMessages(1);
    rendererSide.postMessage({ type: "typed-turn", text: "hi" });
    await nextMessages(2);
    const interviewer = fakes.jobs.started[0]!;
    interviewer.calls.ask({ spoken: "Who is it for?", tag: "useful", recommended: "Me", longForm: "" });
    expect(engine.viewModel().voice.speech.speaking).toBe(true);
    await nextMessages(3);

    rendererSide.postMessage({ type: "hush" });
    await nextMessages(4);
    expect(fakes.speech.playing).toBeNull();

    rendererSide.postMessage({ type: "stop-turn" });
    await nextMessages(5);
    expect(interviewer.interrupts).toBe(1);

    rendererSide.postMessage({ type: "voice-mute", muted: true });
    await nextMessages(6);
    expect(engine.viewModel().voice.speech.muted).toBe(true);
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

    expect(second!.viewModel.screen).toMatchObject({
      kind: "session",
      interview: { live: "thinking aloud" },
    });
  });

  it("routes a turn typed in the renderer through the Session engine and back as a view model", async () => {
    const { engine, rendererSide, nextMessages } = setUp();
    await nextMessages(1);

    rendererSide.postMessage({ type: "typed-turn", text: "Let's talk about sync" });
    const [, second] = await nextMessages(2);

    expect(second).toEqual({ type: "view-model", viewModel: engine.viewModel() });
    expect(texts(engine)).toEqual(["Let's talk about sync"]);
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
    const { engine } = openEngine();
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

    expect(texts(engine)).toEqual(["real"]);
    expect(engine.viewModel().voice.hasDeepgramKey).toBe(false);
  });

  it("routes the owner's moves between screens: picker, Project home, Session and back", async () => {
    const { engine, rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "pick-project", path: RECIPES });
    rendererSide.postMessage({ type: "new-session" });
    rendererSide.postMessage({ type: "show-project" });
    rendererSide.postMessage({ type: "open-session", id: "1" });
    const messages = await nextMessages(6);

    expect(messages.slice(1).map((m) => m.viewModel.screen.kind)).toEqual([
      "projects",
      "project",
      "session",
      "project",
      "session",
    ]);
    const screen = engine.viewModel().screen;
    expect(screen.kind === "session" && screen.session.id).toBe("1");
  });

  it('asks for a folder when the renderer sends "add-folder", and opens its home', async () => {
    const { fakes, rendererSide, nextMessages } = setUp();
    fakes.projects.folders = ["/Volumes/work/side"];
    fakes.projects.choices = ["/Volumes/work/side"];

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "add-folder" });
    const [, , third] = await nextMessages(3);

    expect(third!.viewModel.screen).toMatchObject({
      kind: "project",
      project: { path: "/Volumes/work/side" },
    });
  });

  it('routes "New project…": the name, then the on-screen confirm, then the new Project\'s home', async () => {
    const { fakes, rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "new-project" });
    rendererSide.postMessage({ type: "name-new-project", name: 42, whatItIs: "A plant log" });
    rendererSide.postMessage({ type: "name-new-project", name: "plants" });
    rendererSide.postMessage({ type: "name-new-project", name: "plants", whatItIs: "A plant log" });
    rendererSide.postMessage({ type: "create-new-project" });
    const messages = await nextMessages(6);

    expect(messages.slice(1).map((m) => m.viewModel.screen)).toEqual([
      expect.objectContaining({ kind: "projects" }),
      expect.objectContaining({ kind: "new-project", confirm: null }),
      expect.objectContaining({
        kind: "new-project",
        confirm: { path: "/Users/owner/code/plants", whatItIs: "A plant log" },
      }),
      expect.objectContaining({ kind: "new-project", creating: true }),
      expect.objectContaining({
        kind: "project",
        project: { name: "plants", path: "/Users/owner/code/plants" },
      }),
    ]);
    expect(fakes.projects.created).toEqual([{ name: "plants", whatItIs: "A plant log" }]);
  });
});
