import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine, type SessionEngine } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import type { SpeechMessage } from "./azure-speech";
import type { Screen } from "../engine/view-model";
import { linkRenderer, type HostMessage, type SpeechPlayer } from "./renderer-link";

type ViewModelMessage = Extract<HostMessage, { type: "view-model" }>;
type SessionWork = Extract<Screen, { kind: "session" }>["work"];

/** The agent's voice, at the link's edge: it records what the renderer reports and who is attached. */
class StandInPlayer implements SpeechPlayer {
  readonly attached = new Set<(message: SpeechMessage) => void>();
  readonly playedLines: number[] = [];

  attach(play: (message: SpeechMessage) => void): () => void {
    this.attached.add(play);
    return () => this.attached.delete(play);
  }

  played(line: number): void {
    this.playedLines.push(line);
  }

  /** Sends `message` to every renderer attached. */
  play(message: SpeechMessage): void {
    for (const play of this.attached) play(message);
  }
}

/** A just-started Session, as the open Session's screen shows it. */
const emptySession = {
  kind: "session",
  interview: { entries: [], live: "", notice: null, pointing: { picking: false, chip: null } },
  work: {
    questions: { asked: [], queued: [] },
    activity: [],
    decisions: [],
    interviewer: null,
    spec: null,
    tickets: [],
    confirms: [],
  },
};

// A real MessageChannel stands in for Electron's: the link only needs send and receive.
const open: MessagePort[] = [];
afterEach(() => {
  for (const port of open.splice(0)) port.close();
});

const RECIPES = "/Users/owner/code/recipes";

/** An engine with one app in home's AGENTS.md, a Session already open in it. */
function openEngine() {
  const fakes = createFakeAdapters({ startAt: 0 });
  fakes.projects.listed = [RECIPES];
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
  const player = new StandInPlayer();
  linkRenderer(engine, player, {
    send: (message) => hostSide.postMessage(message),
    onMessage: (handler) => hostSide.on("message", handler),
  });

  const received: ViewModelMessage[] = [];
  const voice: SpeechMessage[] = [];
  const waiters: Array<() => void> = [];
  rendererSide.on("message", (message: HostMessage) => {
    if (message.type === "view-model") received.push(message);
    else voice.push(message);
    waiters.splice(0).forEach((wake) => wake());
  });
  const nextMessages = (count: number) =>
    new Promise<ViewModelMessage[]>((resolve) => {
      const check = () =>
        received.length >= count ? resolve(received.slice(0, count)) : waiters.push(check);
      check();
    });

  /** Waits until the renderer has been sent `count` pieces of the agent's voice. */
  const nextVoice = (count: number) =>
    new Promise<SpeechMessage[]>((resolve) => {
      const check = () => (voice.length >= count ? resolve(voice.slice(0, count)) : waiters.push(check));
      check();
    });
  return { engine, fakes, player, rendererSide, received, nextMessages, nextVoice };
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
      hasAzureSpeechKey: false,
      keys: {
        deepgram: expect.objectContaining({ source: undefined, editable: true }) as unknown,
        azureSpeech: expect.objectContaining({ source: undefined, editable: true }) as unknown,
      },
      speech: { muted: false, speaking: false, paused: false, working: false },
      status: "Listening · agent quiet",
    });
  });

  it("plays the agent's voice in the renderer, and passes back each line it has played", async () => {
    const { player, rendererSide, nextMessages, nextVoice } = setUp();
    await nextMessages(1);
    const pcm = new Int16Array([5, -5]).buffer;

    player.play({ type: "speech-audio", line: 1, pcm });
    player.play({ type: "speech-end", line: 1 });
    const [audio, end] = await nextVoice(2);
    rendererSide.postMessage({ type: "speech-played", line: 1 });
    rendererSide.postMessage({ type: "typed-turn", text: "flush" });
    await nextMessages(2);

    expect(audio!.type === "speech-audio" && [...new Int16Array(audio!.pcm)]).toEqual([5, -5]);
    expect(end).toEqual({ type: "speech-end", line: 1 });
    expect(player.playedLines).toEqual([1]);
  });

  it("stores the Azure Speech key and region the renderer sends, and never sends the key back", async () => {
    const { engine, fakes, rendererSide, nextMessages } = setUp();
    await nextMessages(1);

    rendererSide.postMessage({ type: "azure-key", key: "az-key", region: "eastus" });
    const [, second] = await nextMessages(2);

    expect(fakes.keys.azureSpeechKey).toEqual({ key: "az-key", region: "eastus" });
    expect(second!.viewModel.voice.hasAzureSpeechKey).toBe(true);
    expect(JSON.stringify(engine.viewModel())).not.toContain("az-key");
  });

  it("routes Hush, Skip, Pause and the voice's Mute from the renderer to the Session engine", async () => {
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

    rendererSide.postMessage({ type: "pause", paused: true });
    await nextMessages(7);
    expect(engine.viewModel().voice.speech.paused).toBe(true);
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
    const player = new StandInPlayer();
    const unlink = linkRenderer(engine, player, { send: (m) => sent.push(m), onMessage: () => {} });

    unlink();
    engine.typedTurn("after the reload");

    expect(sent).toHaveLength(1);
    expect(player.attached.size).toBe(0);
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

  it('routes "Adopt repo…": the folder dialog, then the on-screen confirm, then the installer\'s PR and checklist', async () => {
    const { fakes, rendererSide, nextMessages } = setUp();
    fakes.projects.folders = ["/Volumes/work/side-project"];
    fakes.projects.remotes["/Volumes/work/side-project"] = "https://github.com/owner/side-project";
    fakes.projects.choices = ["/Volumes/work/side-project"];

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "adopt-repo" });
    await nextMessages(3);
    rendererSide.postMessage({ type: "confirm-adopt" });
    const messages = await nextMessages(5);

    expect(messages.slice(2).map((m) => m.viewModel.screen)).toEqual([
      expect.objectContaining({
        kind: "adopt",
        remote: "https://github.com/owner/side-project",
        adopted: null,
      }),
      expect.objectContaining({ kind: "adopt", adopting: true }),
      expect.objectContaining({
        kind: "adopt",
        adopted: expect.objectContaining({
          prUrl: "https://github.com/owner/side-project/pull/1",
        }) as unknown,
      }),
    ]);
    expect(fakes.projects.adopted).toHaveLength(1);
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

  it("files the Spec when the renderer sends the owner's confirm, and drops one they decline", async () => {
    const { engine, fakes, rendererSide, received, nextMessages } = setUp();
    /** Waits for the view model the renderer is sent once `ok` holds of the open Session's work. */
    const until = async (ok: (work: SessionWork) => boolean) => {
      for (;;) {
        const screen = received.at(-1)?.viewModel.screen;
        if (screen?.kind === "session" && ok(screen.work)) return;
        await nextMessages(received.length + 1);
      }
    };
    engine.typedTurn("A recipe app");
    const job = fakes.jobs.running().find((j) => j.spec.interviewer)!;
    const confirmId = () => {
      const screen = engine.viewModel().screen;
      return screen.kind === "session" ? screen.work.confirms[0]!.id : "";
    };

    job.calls.writeSpec({ title: "Recipes", body: "Cook things." });
    rendererSide.postMessage({ type: "confirm", id: 7 });
    rendererSide.postMessage({ type: "decline", id: confirmId() });
    await until((work) => work.confirms.length === 0);
    expect(fakes.issues.issues).toEqual([]);

    job.calls.writeSpec({ title: "Recipes", body: "Cook things." });
    rendererSide.postMessage({ type: "confirm", id: confirmId() });
    await until((work) => work.spec !== null);
    expect(fakes.issues.issues).toMatchObject([{ number: 1, title: "Recipes", body: "Cook things." }]);
  });

  it("routes pick mode, a pick of a Spec section or a Ticket, and dropping the chip, to the Session engine", async () => {
    const { engine, fakes, rendererSide, received, nextMessages } = setUp();
    type Pointing = Extract<Screen, { kind: "session" }>["interview"]["pointing"];
    /** Waits for the view model the renderer is sent once `ok` holds of the open Session's pointing. */
    const until = async (ok: (pointing: Pointing) => boolean) => {
      for (;;) {
        const screen = received.at(-1)?.viewModel.screen;
        if (screen?.kind === "session" && ok(screen.interview.pointing)) return;
        await nextMessages(received.length + 1);
      }
    };
    engine.typedTurn("A recipe app");
    const job = fakes.jobs.running().find((j) => j.spec.interviewer)!;
    job.calls.writeSpec({ title: "Recipes", body: "## Problem\n\nNo recipes." });
    const screen = engine.viewModel().screen;
    if (screen.kind !== "session") throw new Error("no Session open");
    await engine.confirm(screen.work.confirms[0]!.id);

    // A pick whose place is not a whole number is not passed on: pick mode stays on, with no chip.
    rendererSide.postMessage({ type: "set-picking", on: true });
    await until((p) => p.picking === true);
    rendererSide.postMessage({
      type: "pick",
      target: { kind: "spec-section", index: "0", heading: "Problem" },
    });
    rendererSide.postMessage({ type: "set-picking", on: false });
    await until((p) => p.picking === false);
    expect(received.at(-1)!.viewModel.screen).toMatchObject({ interview: { pointing: { chip: null } } });
    // Nor is pick mode that is not true or false: the pick after it finds pick mode off.
    rendererSide.postMessage({ type: "set-picking", on: "yes" });
    rendererSide.postMessage({
      type: "pick",
      target: { kind: "spec-section", index: 0, heading: "Problem" },
    });
    rendererSide.postMessage({ type: "set-picking", on: true });
    await until((p) => p.picking === true);
    expect(received.at(-1)!.viewModel.screen).toMatchObject({ interview: { pointing: { chip: null } } });

    rendererSide.postMessage({
      type: "pick",
      target: { kind: "spec-section", index: 0, heading: "Problem" },
    });
    await until((p) => p.chip !== null);
    expect(received.at(-1)!.viewModel.screen).toMatchObject({
      interview: { pointing: { picking: false, chip: { kind: "spec-section", heading: "Problem" } } },
    });

    rendererSide.postMessage({ type: "drop-chip" });
    await until((p) => p.chip === null);
    rendererSide.postMessage({ type: "set-picking", on: true });
    rendererSide.postMessage({ type: "pick", target: { kind: "ticket", number: "1" } });
    rendererSide.postMessage({ type: "set-picking", on: false });
    await until((p) => !p.picking);
    expect(received.at(-1)!.viewModel.screen).toMatchObject({ interview: { pointing: { chip: null } } });
  });

  it("shows the prototype whose Web view tab the owner clicked, and ignores a tab with no purpose", async () => {
    const { engine, fakes, rendererSide, received, nextMessages } = setUp();
    const shown = () => {
      const screen = received.at(-1)?.viewModel.screen;
      return screen?.kind === "session"
        ? screen.web.prototypes.filter((p) => p.shown).map((p) => p.purpose)
        : [];
    };
    engine.typedTurn("A recipe app");
    const conductor = fakes.jobs.conductor().calls;
    const prototype = "mattpocock-skills:prototype";
    conductor.startJob({ skill: prototype, purpose: "the recipe list", byOwner: false });
    conductor.startJob({ skill: prototype, purpose: "the shopping list", byOwner: false });
    const [list, shopping] = fakes.prototypes.running();
    list!.calls.ready("http://127.0.0.1:51234/");
    shopping!.calls.ready("http://127.0.0.1:51235/");
    await nextMessages(received.length + 1);

    rendererSide.postMessage({ type: "show-prototype" });
    rendererSide.postMessage({ type: "show-prototype", purpose: "the shopping list" });
    while (shown()[0] !== "the shopping list") await nextMessages(received.length + 1);
    expect(shown()).toEqual(["the shopping list"]);
  });
});
