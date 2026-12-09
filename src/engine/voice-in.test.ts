import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "./playbook";
import { createSessionEngine } from "./session-engine";
import { createFakeAdapters } from "./fakes";
import type { Screen, ViewModel } from "./view-model";

const RECIPES = "/Users/owner/code/recipes";
const DISCOVERY = parsePlaybook(discovery);

/** The open Session's Interview pane; fails the test if no Session is open. */
function interview(viewModel: ViewModel) {
  const screen: Screen = viewModel.screen;
  if (screen.kind !== "session") throw new Error(`expected an open Session, got ${screen.kind}`);
  return screen.interview;
}

/** Riffbook with a Session open in a Project: spoken turns, like typed ones, belong to one. */
function setUp(startAt = 1_000) {
  const fakes = createFakeAdapters({ startAt });
  fakes.projects.listed = [RECIPES];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
  engine.pickProject(RECIPES);
  engine.newSession();
  const flux = fakes.turnEvents;
  const entries = () => interview(engine.viewModel()).entries.map((e) => e.text);
  /** The turns sent to the Jobs, without the Skill command the first one starts the Interviewer with. */
  const sentTurns = () =>
    fakes.jobs.started
      .flatMap((job) => job.turns)
      .map((turn) => turn.replace(/^\/mattpocock-skills:grilling /, ""));
  return { engine, fakes, flux, entries, sentTurns };
}

const frame = () => new ArrayBuffer(2_560);

describe("Session engine: the live transcript", () => {
  it("shows the owner's words as Flux hears them, before the turn ends", () => {
    const { engine, flux, entries } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "Let's build" });
    expect(interview(engine.viewModel()).live).toBe("Let's build");
    flux.emit({ type: "Update", transcript: "Let's build a recipe app" });

    expect(interview(engine.viewModel()).live).toBe("Let's build a recipe app");
    expect(entries()).toEqual([]);
  });

  it("sends live words to the Interviewer as they grow, without starting a turn", () => {
    const { engine, fakes, flux, sentTurns } = setUp();
    engine.typedTurn("A recipe app");

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "offline" });
    flux.emit({ type: "Update", transcript: "offline" });
    flux.emit({ type: "Update", transcript: "offline mode" });

    expect(fakes.jobs.started).toHaveLength(1);
    expect(fakes.jobs.started[0]!.liveWords).toEqual(["offline", "offline mode"]);
    expect(sentTurns()).toEqual(["A recipe app"]);
  });

  it("starts no Interviewer for live words alone", () => {
    const { fakes, flux } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "offline" });

    expect(fakes.jobs.started).toEqual([]);
  });

  it("tells listeners about each change to the live transcript", () => {
    const { engine, flux } = setUp();
    const lives: string[] = [];
    engine.onViewModel((vm) => lives.push(interview(vm).live));

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "hello" });

    expect(lives).toEqual(["hello"]);
  });
});

describe("Session engine: end of a spoken turn", () => {
  it("ends the turn 1.5 s after Flux's EndOfTurn, not before", () => {
    const { engine, fakes, flux, entries, sentTurns } = setUp(10_000);

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "What about sync" });
    flux.emit({ type: "EndOfTurn", transcript: "What about sync?" });
    fakes.clock.advance(1_499);
    expect(entries()).toEqual([]);
    expect(sentTurns()).toEqual([]);

    fakes.clock.advance(1);
    expect(interview(engine.viewModel()).entries).toEqual([
      { id: "entry-1", speaker: "owner", text: "What about sync?", at: 11_500 },
    ]);
    expect(sentTurns()).toEqual(["What about sync?"]);
    expect(interview(engine.viewModel()).live).toBe("");
  });

  it("new words inside the hold cancel it, and the turn carries on with them", () => {
    const { fakes, flux, entries, sentTurns } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "EndOfTurn", transcript: "I want a recipe app" });
    fakes.clock.advance(1_000);
    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "that works offline" });
    fakes.clock.advance(5_000);
    expect(entries()).toEqual([]);

    flux.emit({ type: "EndOfTurn", transcript: "that works offline" });
    fakes.clock.advance(1_500);
    expect(entries()).toEqual(["I want a recipe app that works offline"]);
    expect(sentTurns()).toEqual(["I want a recipe app that works offline"]);
  });

  it("new words alone inside the hold cancel it, without a StartOfTurn", () => {
    const { fakes, flux, entries } = setUp();

    flux.emit({ type: "EndOfTurn", transcript: "first part" });
    fakes.clock.advance(1_000);
    flux.emit({ type: "Update", transcript: "and more" });
    fakes.clock.advance(10_000);

    expect(entries()).toEqual([]);
  });

  it("StartOfTurn alone inside the hold cancels it", () => {
    const { fakes, flux, entries } = setUp();

    flux.emit({ type: "EndOfTurn", transcript: "so" });
    fakes.clock.advance(500);
    flux.emit({ type: "StartOfTurn" });
    fakes.clock.advance(10_000);

    expect(entries()).toEqual([]);
  });

  it("an Update that repeats the ended words does not cancel the hold", () => {
    const { fakes, flux, entries } = setUp();

    flux.emit({ type: "EndOfTurn", transcript: "done" });
    flux.emit({ type: "Update", transcript: "" });
    fakes.clock.advance(1_500);

    expect(entries()).toEqual(["done"]);
  });

  it('"go ahead" ends the turn at once, sends Flux ForceEndTurn, and leaves the words out', () => {
    const { engine, fakes, flux, entries, sentTurns } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "Make it dark mode. Go ahead" });

    expect(entries()).toEqual(["Make it dark mode."]);
    expect(sentTurns()).toEqual(["Make it dark mode."]);
    expect(fakes.turnEvents.forcedEnds).toBe(1);
    expect(interview(engine.viewModel()).live).toBe("");
  });

  it('after "go ahead", the EndOfTurn Flux sends for the forced turn adds no second turn', () => {
    const { fakes, flux, entries } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "dark mode, go ahead" });
    flux.emit({ type: "Update", transcript: "dark mode, go ahead." });
    flux.emit({ type: "EndOfTurn", transcript: "dark mode, go ahead." });
    fakes.clock.advance(5_000);

    expect(entries()).toEqual(["dark mode"]);
    expect(fakes.turnEvents.forcedEnds).toBe(1);

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "EndOfTurn", transcript: "next thing" });
    fakes.clock.advance(1_500);
    expect(entries()).toEqual(["dark mode", "next thing"]);
  });

  it('"go ahead" during the hold ends the held turn at once', () => {
    const { fakes, flux, entries } = setUp();

    flux.emit({ type: "EndOfTurn", transcript: "Use SQLite" });
    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "go ahead" });

    expect(entries()).toEqual(["Use SQLite"]);
  });

  it("does not mistake words like 'go ahead' inside a longer word for the command", () => {
    const { flux, entries } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "we can't forego aheadness" });

    expect(entries()).toEqual([]);
  });

  it('"go ahead" in the middle of a sentence is not the command', () => {
    const { fakes, flux, entries } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "Let's go ahead and add login" });
    flux.emit({ type: "EndOfTurn", transcript: "Let's go ahead and add login." });
    fakes.clock.advance(1_499);
    expect(entries()).toEqual([]);
    fakes.clock.advance(1);

    expect(entries()).toEqual(["Let's go ahead and add login."]);
    expect(fakes.turnEvents.forcedEnds).toBe(0);
  });

  it('"go ahead" heard first in Flux\'s EndOfTurn ends the turn at once, without the words', () => {
    const { flux, entries } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "Make it dark mode" });
    flux.emit({ type: "EndOfTurn", transcript: "Make it dark mode, go ahead." });

    expect(entries()).toEqual(["Make it dark mode"]);
  });

  it("an empty EndOfTurn adds no turn", () => {
    const { fakes, flux, entries, sentTurns } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "EndOfTurn", transcript: "   " });
    fakes.clock.advance(1_500);

    expect(entries()).toEqual([]);
    expect(sentTurns()).toEqual([]);
  });
});

describe("Session engine: typed and spoken turns share one path", () => {
  it("a spoken first turn starts the Interviewer, as a typed one does", () => {
    const { fakes, flux } = setUp();

    flux.emit({ type: "EndOfTurn", transcript: "A tiny plant app" });
    fakes.clock.advance(1_500);

    expect(fakes.jobs.started.map((job) => job.spec)).toEqual([
      {
        skill: "mattpocock-skills:grilling",
        purpose: "interview the owner",
        interviewer: true,
        skills: DISCOVERY.skills,
        writesPrototypeOf: null,
      },
    ]);
    expect(fakes.jobs.started[0]!.turns).toEqual(["/mattpocock-skills:grilling A tiny plant app"]);
    expect(fakes.jobs.conductor().turns.at(-1)).toMatch(/The owner's turn: A tiny plant app$/);
  });

  it('a turn ended by "go ahead" lets the Conductor route before Flux\'s own EndOfTurn', () => {
    const { fakes, flux } = setUp();

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "A tiny plant app, go ahead" });

    expect(
      fakes.jobs
        .conductor()
        .calls.startJob({ skill: "mattpocock-skills:research", purpose: "plant sensors", byOwner: false }),
    ).toEqual({ ok: true });
  });

  it("a typed turn and a spoken one land in the Interview pane and the Jobs alike", () => {
    const { engine, fakes, flux, sentTurns } = setUp(0);

    engine.typedTurn("typed");
    flux.emit({ type: "EndOfTurn", transcript: "spoken" });
    fakes.clock.advance(1_500);

    expect(interview(engine.viewModel()).entries).toEqual([
      { id: "entry-1", speaker: "owner", text: "typed", at: 0 },
      { id: "entry-2", speaker: "owner", text: "spoken", at: 1_500 },
    ]);
    expect(sentTurns()).toEqual(["typed", "spoken"]);
  });

  it("a typed turn sent during the hold goes after the held spoken words, which end at once", () => {
    const { engine, fakes, flux, entries } = setUp();

    flux.emit({ type: "EndOfTurn", transcript: "spoken first" });
    engine.typedTurn("typed second");
    fakes.clock.advance(5_000);

    expect(entries()).toEqual(["spoken first", "typed second"]);
  });
});

describe("Session engine: voice settings, applied live", () => {
  it("starts with a 1.5 s hold, a 0.7 threshold and no keyterms, and tells Flux so", () => {
    const { engine, fakes } = setUp();

    expect(engine.viewModel().voice.settings).toEqual({ holdMs: 1_500, eotThreshold: 0.7, keyterms: [] });
    expect(fakes.turnEvents.configured).toEqual([
      { eotThreshold: 0.7, keyterms: [] },
      { eotThreshold: 0.7, keyterms: ["recipes"] },
    ]);
  });

  it("gives Flux the open Project's name as a keyterm, ahead of the owner's, and drops it on the picker", () => {
    const { engine, fakes } = setUp();
    engine.changeSettings({ keyterms: ["PWHL", "recipes"] });

    engine.showProjects();

    expect(fakes.turnEvents.configured.slice(1)).toEqual([
      { eotThreshold: 0.7, keyterms: ["recipes"] },
      { eotThreshold: 0.7, keyterms: ["recipes", "PWHL"] },
      { eotThreshold: 0.7, keyterms: ["PWHL", "recipes"] },
    ]);
    expect(engine.viewModel().voice.settings.keyterms).toEqual(["PWHL", "recipes"]);
  });

  it("a new hold applies to the next end of turn without restarting the Session", () => {
    const { engine, fakes, flux, entries } = setUp();
    engine.typedTurn("before");

    engine.changeSettings({ holdMs: 600 });
    flux.emit({ type: "EndOfTurn", transcript: "quick" });
    fakes.clock.advance(599);
    expect(entries()).toEqual(["before"]);
    fakes.clock.advance(1);

    expect(entries()).toEqual(["before", "quick"]);
    expect(engine.viewModel().voice.settings.holdMs).toBe(600);
  });

  it("a new threshold or keyterms go to Flux at once, and show in the view model", () => {
    const { engine, fakes } = setUp();

    engine.changeSettings({ eotThreshold: 0.85 });
    engine.changeSettings({ keyterms: [" Riffbook ", "PWHL", "", "LED"] });

    expect(fakes.turnEvents.configured.slice(2)).toEqual([
      { eotThreshold: 0.85, keyterms: ["recipes"] },
      { eotThreshold: 0.85, keyterms: ["recipes", "Riffbook", "PWHL", "LED"] },
    ]);
    expect(engine.viewModel().voice.settings).toEqual({
      holdMs: 1_500,
      eotThreshold: 0.85,
      keyterms: ["Riffbook", "PWHL", "LED"],
    });
  });

  it("ignores values Flux or the hold cannot take, keeping the last good ones", () => {
    const { engine, fakes } = setUp();

    engine.changeSettings({ eotThreshold: 0.95 });
    engine.changeSettings({ eotThreshold: 0.4 });
    engine.changeSettings({ eotThreshold: Number.NaN });
    engine.changeSettings({ holdMs: -1 });
    engine.changeSettings({ holdMs: 10_001 });
    engine.changeSettings({ holdMs: Number.POSITIVE_INFINITY });

    expect(engine.viewModel().voice.settings).toEqual({ holdMs: 1_500, eotThreshold: 0.7, keyterms: [] });
    expect(fakes.turnEvents.configured).toHaveLength(2);
  });

  it("gives out settings a listener cannot use to change the Session", () => {
    const { engine } = setUp();
    engine.changeSettings({ keyterms: ["one"] });

    (engine.viewModel().voice.settings.keyterms as string[]).push("forged");

    expect(engine.viewModel().voice.settings.keyterms).toEqual(["one"]);
  });
});

describe("Session engine: the mic", () => {
  it("sends mic audio to Flux while the mic is open", () => {
    const { engine, fakes } = setUp();
    const first = frame();

    engine.audio(first);

    expect(fakes.turnEvents.audio).toEqual([first]);
    expect(engine.viewModel().voice.mic).toEqual({ muted: false, mode: "open", holding: false, live: true });
  });

  it("sends nothing while the mic is muted, and again once unmuted", () => {
    const { engine, fakes } = setUp();

    engine.setMic({ muted: true });
    engine.audio(frame());
    expect(engine.viewModel().voice.mic.live).toBe(false);
    engine.setMic({ muted: false });
    engine.audio(frame());

    expect(fakes.turnEvents.audio).toHaveLength(1);
  });

  it("in hold-to-talk, sends audio only while the owner holds the key", () => {
    const { engine, fakes } = setUp();

    engine.setMic({ mode: "hold-to-talk" });
    engine.audio(frame());
    engine.setMic({ holding: true });
    engine.audio(frame());
    engine.setMic({ holding: false });
    engine.audio(frame());

    expect(fakes.turnEvents.audio).toHaveLength(1);
  });

  it("letting go of the talk key mid-turn ends the turn with what was heard, and Flux's turn with it", () => {
    const { engine, fakes, flux, entries } = setUp();
    engine.setMic({ mode: "hold-to-talk", holding: true });

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "Add a shopping list" });
    engine.setMic({ holding: false });

    expect(entries()).toEqual(["Add a shopping list"]);
    expect(interview(engine.viewModel()).live).toBe("");
    expect(fakes.turnEvents.forcedEnds).toBe(1);
    flux.emit({ type: "EndOfTurn", transcript: "Add a shopping list" });
    fakes.clock.advance(5_000);
    expect(entries()).toEqual(["Add a shopping list"]);
  });

  it("muting mid-turn ends the turn with what was heard, and it reaches the Conductor", () => {
    const { engine, fakes, flux, entries } = setUp();
    engine.typedTurn("A recipe app");
    const conductor = fakes.jobs.conductors[0]!;

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "and offline" });
    engine.setMic({ muted: true });

    expect(entries()).toEqual(["A recipe app", "and offline"]);
    expect(conductor.turns.at(-1)).toContain("The owner's turn: and offline");
  });

  it("muting with no words heard yet ends nothing", () => {
    const { engine, fakes, flux, entries } = setUp();

    flux.emit({ type: "StartOfTurn" });
    engine.setMic({ muted: true });

    expect(entries()).toEqual([]);
    expect(fakes.turnEvents.forcedEnds).toBe(0);
  });

  it("mute wins over holding the key", () => {
    const { engine, fakes } = setUp();

    engine.setMic({ mode: "hold-to-talk", holding: true, muted: true });
    engine.audio(frame());

    expect(fakes.turnEvents.audio).toEqual([]);
  });
});

describe("Session engine: the Deepgram key", () => {
  it("stores the key the owner enters, and shows only that one is set", () => {
    const { engine, fakes } = setUp();
    expect(engine.viewModel().voice.hasDeepgramKey).toBe(false);

    engine.setDeepgramKey("  dg-secret  ");

    expect(fakes.keys.deepgramKey).toBe("dg-secret");
    expect(engine.viewModel().voice.hasDeepgramKey).toBe(true);
    expect(JSON.stringify(engine.viewModel())).not.toContain("dg-secret");
  });

  it("ignores a blank key", () => {
    const { engine, fakes } = setUp();

    engine.setDeepgramKey("   ");

    expect(fakes.keys.deepgramKey).toBeUndefined();
  });

  it("reports a key stored before the Session started", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    fakes.keys.save({ DEEPGRAM_API_KEY: "from-last-time" });

    const engine = createSessionEngine(fakes.adapters, DISCOVERY);

    expect(engine.viewModel().voice.hasDeepgramKey).toBe(true);
  });
});

describe("Session engine: where the voice keys come from", () => {
  it("prefers the environment over ~/.config/riffbook/.env, and that file over a saved key", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    const deepgram = () => engine.viewModel().voice.keys.deepgram;

    fakes.keys.save({ DEEPGRAM_API_KEY: "saved" });
    expect(deepgram()).toEqual({ source: "saved", editable: true, note: "saved" });

    fakes.keys.envFileKeys = { DEEPGRAM_API_KEY: "from-file" };
    expect(deepgram()).toEqual({
      source: "env-file",
      editable: false,
      note: "from ~/.config/riffbook/.env",
    });

    fakes.keys.environmentKeys = { DEEPGRAM_API_KEY: "from-env" };
    expect(deepgram()).toEqual({ source: "environment", editable: false, note: "from the environment" });
    expect(JSON.stringify(engine.viewModel())).not.toMatch(/saved"|from-file|from-env/);
  });

  it("takes the Azure Speech key and its region whole from one place, the highest that sets both", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    fakes.keys.environmentKeys = { AZURE_SPEECH_KEY: "env-key" };
    fakes.keys.envFileKeys = { AZURE_SPEECH_KEY: "file-key", AZURE_SPEECH_REGION: "westeurope" };

    expect(engine.viewModel().voice.keys.azureSpeech.source).toBe("env-file");
    expect(engine.viewModel().voice.hasAzureSpeechKey).toBe(true);
  });

  it("does not save a key Voice settings cannot change, because a higher place sets it", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    fakes.keys.envFileKeys = { DEEPGRAM_API_KEY: "from-file" };
    fakes.keys.environmentKeys = { AZURE_SPEECH_KEY: "env-key", AZURE_SPEECH_REGION: "eastus" };

    engine.setDeepgramKey("typed");
    engine.setAzureSpeechKey("typed", "westus");

    expect(fakes.keys.savedKeys).toEqual({});
  });

  it("still saves a key no higher place sets, beside one that is overridden", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    fakes.keys.envFileKeys = { DEEPGRAM_API_KEY: "from-file" };

    engine.setAzureSpeechKey("typed", "westus");

    expect(fakes.keys.azureSpeechKey).toEqual({ key: "typed", region: "westus" });
    expect(engine.viewModel().voice.keys.azureSpeech).toEqual({
      source: "saved",
      editable: true,
      note: "saved",
    });
  });

  it("shows a key as missing again when the store takes back a save that failed", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    const shown: boolean[] = [];
    engine.onViewModel((viewModel) => shown.push(viewModel.voice.hasDeepgramKey));

    engine.setDeepgramKey("typed");
    fakes.keys.savedElsewhere({});

    expect(shown).toEqual([true, false]);
    expect(engine.viewModel().voice.keys.deepgram).toMatchObject({ source: undefined, editable: true });
  });

  it("lets no key be entered where nothing can encrypt it, and says so", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    fakes.keys.canSaveKeys = false;
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);

    engine.setDeepgramKey("typed");
    engine.setAzureSpeechKey("typed", "westus");

    expect(fakes.keys.savedKeys).toEqual({});
    expect(engine.viewModel().voice.keys.deepgram).toEqual({
      source: undefined,
      editable: false,
      note: "No Deepgram key: set DEEPGRAM_API_KEY in ~/.config/riffbook/.env or the environment; Riffbook cannot encrypt a key entered here.",
    });
    expect(engine.viewModel().voice.keys.azureSpeech.editable).toBe(false);
  });

  it("names both ways to set a missing key", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);

    const { deepgram, azureSpeech } = engine.viewModel().voice.keys;

    expect(deepgram).toEqual({
      source: undefined,
      editable: true,
      note: "No Deepgram key: set DEEPGRAM_API_KEY in ~/.config/riffbook/.env or the environment, or enter it here.",
    });
    expect(azureSpeech.note).toBe(
      "No Azure Speech key: set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in ~/.config/riffbook/.env or the environment, or enter them here.",
    );
  });
});

describe("Session engine: the mic belongs to an open Session", () => {
  it("hears nothing on the Project picker or a Project home", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    fakes.projects.listed = [RECIPES];
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);

    engine.audio(frame());
    expect(engine.viewModel().voice.mic.live).toBe(false);
    engine.pickProject(RECIPES);
    engine.audio(frame());
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "nobody is listening" });
    fakes.clock.advance(1_500);

    expect(fakes.turnEvents.audio).toEqual([]);
    expect(fakes.jobs.started).toEqual([]);
    expect(fakes.appData.sessions(RECIPES)).toEqual([]);
  });

  it("hears nothing in a Done Session, which is only read", () => {
    const fakes = createFakeAdapters({ startAt: 0 });
    fakes.projects.listed = [RECIPES];
    fakes.appData.saveSession({
      id: "1",
      projectPath: RECIPES,
      state: "Done",
      startedAt: 0,
      playbook: "Discovery",
      jobs: [],
      transcript: [],
    });
    const engine = createSessionEngine(fakes.adapters, DISCOVERY);
    engine.pickProject(RECIPES);
    engine.openSession("1");

    engine.audio(frame());
    fakes.turnEvents.emit({ type: "EndOfTurn", transcript: "too late" });
    fakes.clock.advance(1_500);

    expect(engine.viewModel().voice.mic.live).toBe(false);
    expect(fakes.turnEvents.audio).toEqual([]);
    expect(interview(engine.viewModel()).entries).toEqual([]);
  });

  it("leaving a Session drops its unfinished spoken words, and ends Flux's turn unheard", () => {
    const { engine, fakes, flux } = setUp();
    flux.emit({ type: "EndOfTurn", transcript: "held words" });
    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "and more" });

    engine.showProjectHome();
    engine.newSession();
    flux.emit({ type: "EndOfTurn", transcript: "and more words" });
    fakes.clock.advance(5_000);

    expect(fakes.turnEvents.forcedEnds).toBe(1);
    expect(interview(engine.viewModel())).toMatchObject({ entries: [], live: "" });
    expect(fakes.appData.sessions(RECIPES).flatMap((s) => s.transcript)).toEqual([]);
  });
});
