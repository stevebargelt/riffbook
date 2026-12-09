import { describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import type { AskedQuestion } from "./adapters";
import { createFakeAdapters } from "./fakes";
import { parsePlaybook } from "./playbook";
import { createSessionEngine } from "./session-engine";
import type { ViewModel } from "./view-model";

const RECIPES = "/Users/owner/code/recipes";
const DISCOVERY = parsePlaybook(discovery);

function question(spoken: string): AskedQuestion {
  return { spoken, tag: "useful", recommended: "yes", longForm: `Why: ${spoken}` };
}

function session(viewModel: ViewModel) {
  const { screen } = viewModel;
  if (screen.kind !== "session") throw new Error(`expected an open Session, got ${screen.kind}`);
  return screen;
}

/** A Session open in a Project, its first turn typed, so its Interviewer is running. */
function setUp() {
  const fakes = createFakeAdapters({ startAt: 1_000 });
  fakes.projects.listed = [RECIPES];
  const engine = createSessionEngine(fakes.adapters, DISCOVERY);
  engine.pickProject(RECIPES);
  engine.newSession();
  engine.typedTurn("A tiny app that reminds me to water my plants");
  const interviewer = () => fakes.jobs.running()[0]!;
  const speech = fakes.speech;
  const flux = fakes.turnEvents;
  const agentEntries = () =>
    session(engine.viewModel()).interview.entries.filter((e) => e.speaker === "agent");
  /** The owner says `words` and stops; the turn ends after the hold. */
  const spokenTurn = (words: string) => {
    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: words });
    flux.emit({ type: "EndOfTurn", transcript: words });
    fakes.clock.advance(1_500);
  };
  return { engine, fakes, interviewer, speech, flux, agentEntries, spokenTurn };
}

describe("voice out: when the front speaks", () => {
  it("speaks the top queued question at the gap after the owner's turn, one line per turn", () => {
    const { speech, interviewer, spokenTurn } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));
    speech.finish();
    interviewer().calls.ask(question("Indoor plants or garden?"));
    interviewer().calls.ask(question("Which phone?"));

    expect(speech.spoken).toEqual(["Who waters them now?"]);

    spokenTurn("Just me");

    expect(speech.spoken).toEqual(["Who waters them now?", "Indoor plants or garden?"]);
  });

  it("speaks nothing after a silence, however many questions arrive", () => {
    const { speech, interviewer, fakes } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));
    speech.finish();

    fakes.clock.advance(60_000);
    interviewer().calls.ask(question("Indoor plants or garden?"));
    fakes.clock.advance(60_000);

    expect(speech.spoken).toEqual(["Who waters them now?"]);
    expect(speech.playing).toBeNull();
  });

  it("speaks no question over the owner while they are talking; it waits for their turn's end", () => {
    const { speech, interviewer, flux, fakes } = setUp();
    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "and also" });

    interviewer().calls.ask(question("Who waters them now?"));
    expect(speech.spoken).toEqual([]);

    flux.emit({ type: "EndOfTurn", transcript: "and also the balcony" });
    fakes.clock.advance(1_500);
    expect(speech.spoken).toEqual(["Who waters them now?"]);
  });

  it("says a second line only once the first has been heard", () => {
    const { speech, interviewer, agentEntries } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));
    interviewer().calls.reply("A reminder app, then.");

    expect(speech.spoken).toEqual(["Who waters them now?"]);
    expect(agentEntries().map((e) => e.text)).toEqual(["Who waters them now?"]);

    speech.finish();
    expect(speech.spoken).toEqual(["Who waters them now?", "A reminder app, then."]);
    expect(agentEntries().map((e) => e.text)).toEqual(["Who waters them now?", "A reminder app, then."]);
  });
});

describe("voice out: a direct question", () => {
  it("plays the thinking cue until the Interviewer's reply, then speaks the reply", () => {
    const { engine, speech, interviewer } = setUp();
    engine.typedTurn("What do you think, web or native?");

    interviewer().calls.thinking();
    expect(speech.playing).toBe("cue");
    expect(engine.viewModel().voice.speech.speaking).toBe(true);

    interviewer().calls.reply("Web first: it is quicker to try.");
    expect(speech.playing).toMatchObject({ text: "Web first: it is quicker to try." });
    expect(speech.cues).toBe(1);
  });

  it("plays the cue after the line already playing, and stops it for the reply", () => {
    const { engine, speech, interviewer } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));
    engine.typedTurn("Me. What do you think, web or native?");

    interviewer().calls.thinking();
    expect(speech.cues).toBe(0);
    speech.finish();
    expect(speech.playing).toBe("cue");

    interviewer().calls.reply("Web first.");
    expect(speech.spoken.at(-1)).toBe("Web first.");
  });

  it("stops the cue when the Interviewer fails before it replies", () => {
    const { engine, speech, interviewer } = setUp();
    engine.typedTurn("What do you think?");
    interviewer().calls.thinking();

    interviewer().calls.failed({ kind: "error", message: "boom" });

    expect(speech.playing).toBeNull();
    expect(engine.viewModel().voice.speech.speaking).toBe(false);
  });

  it("plays no cue with the voice muted", () => {
    const { engine, speech, interviewer } = setUp();
    engine.setVoiceMuted(true);
    engine.typedTurn("What do you think?");

    interviewer().calls.thinking();

    expect(speech.cues).toBe(0);
  });

  it("plays the cue again when the voice is unmuted before the reply", () => {
    const { engine, speech, interviewer } = setUp();
    engine.typedTurn("What do you think?");
    interviewer().calls.thinking();
    engine.setVoiceMuted(true);
    expect(speech.playing).toBeNull();

    engine.setVoiceMuted(false);

    expect(speech.playing).toBe("cue");
    expect(engine.viewModel().voice.speech.speaking).toBe(true);
  });
});

describe("voice out: barge-in", () => {
  it("does not stop for a backchannel", () => {
    const { speech, interviewer, flux } = setUp();
    interviewer().calls.ask(question("Should the reminder come every morning? I'd say yes."));

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "Mm-hm." });
    flux.emit({ type: "Update", transcript: "Mm-hm, yeah" });
    flux.emit({ type: "Update", transcript: "Mm-hm, yeah. Okay" });

    expect(speech.stops).toBe(0);
    expect(speech.playing).not.toBeNull();
  });

  it("stops on the first real word, drops the rest of the line and marks the cut in the transcript", () => {
    const { engine, speech, interviewer, flux, agentEntries } = setUp();
    interviewer().calls.ask(question("Should the reminder come every morning? I'd say yes."));
    interviewer().calls.reply("Also, a later line.");
    speech.heard = "Should the reminder co".length;

    flux.emit({ type: "StartOfTurn" });
    flux.emit({ type: "Update", transcript: "yeah" });
    expect(speech.stops).toBe(0);
    flux.emit({ type: "Update", transcript: "yeah no wait" });

    expect(speech.playing).toBeNull();
    expect(agentEntries()).toMatchObject([
      { text: "Should the reminder", cut: true },
      { text: "Also, a later line." },
    ]);
    expect(agentEntries()[1]!.cut).toBeUndefined();
    expect(speech.spoken).toEqual(["Should the reminder come every morning? I'd say yes."]);
    expect(engine.viewModel().voice.speech.speaking).toBe(false);
  });

  it("keeps the cut in the Session's record, and tells the Jobs where it was cut", () => {
    const { engine, fakes, speech, interviewer, flux } = setUp();
    interviewer().calls.ask(question("Should the reminder come every morning?"));
    speech.heard = "Should the reminder ".length;
    flux.emit({ type: "Update", transcript: "evenings" });

    const saved = fakes.appData.sessions(RECIPES)[0]!;
    expect(saved.transcript.at(-1)).toMatchObject({ text: "Should the reminder", cut: true });

    engine.showProjectHome();
    engine.openSession(saved.id);
    engine.typedTurn("back");
    expect(fakes.jobs.running()[0]!.turns[0]).toContain(
      "Interviewer: Should the reminder [cut off by the owner]",
    );
  });

  it("leaves a line heard whole unmarked", () => {
    const { speech, interviewer, flux, agentEntries } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));
    speech.finish();

    flux.emit({ type: "Update", transcript: "my partner" });

    expect(speech.stops).toBe(0);
    expect(agentEntries()[0]).not.toHaveProperty("cut");
  });
});

describe("voice out: Hush, Stop and Mute", () => {
  it("Hush stops the voice at once and the work goes on", () => {
    const { engine, speech, interviewer, agentEntries } = setUp();
    interviewer().calls.ask(question("Should the reminder come every morning?"));
    speech.heard = "Should the ".length;

    engine.hush();

    expect(speech.playing).toBeNull();
    expect(agentEntries()).toMatchObject([{ text: "Should the", cut: true }]);
    expect(interviewer().closed).toBe(false);
    expect(interviewer().interrupts).toBe(0);
    engine.typedTurn("Every evening");
    interviewer().calls.ask(question("What time?"));
    expect(speech.spoken.at(-1)).toBe("What time?");
  });

  it("shows the lines waiting behind the one stopped, without speaking them", () => {
    const { engine, speech, interviewer, agentEntries } = setUp();
    interviewer().calls.ask(question("Should the reminder come every morning?"));
    interviewer().calls.reply("A reminder app, then.");
    speech.heard = "Should the ".length;

    engine.hush();

    expect(agentEntries().map((e) => e.text)).toEqual(["Should the", "A reminder app, then."]);
    expect(speech.spoken).toEqual(["Should the reminder come every morning?"]);
  });

  it("Stop: a reply already on its way shows and is not spoken or cued, until the owner's next turn", () => {
    const { engine, speech, interviewer, agentEntries } = setUp();
    engine.typedTurn("What do you think?");

    engine.stopTurn();
    interviewer().calls.thinking();
    interviewer().calls.reply("Web first.");

    expect(speech.cues).toBe(0);
    expect(speech.spoken).toEqual([]);
    expect(agentEntries().at(-1)?.text).toBe("Web first.");
    engine.typedTurn("And then?");
    interviewer().calls.reply("Then native.");
    expect(speech.spoken).toEqual(["Then native."]);
  });

  it("Stop hushes and halts the Interviewer's turn, so its late reply is not owed a line", () => {
    const { engine, speech, interviewer } = setUp();
    engine.typedTurn("What do you think?");
    interviewer().calls.thinking();

    engine.stopTurn();

    expect(speech.playing).toBeNull();
    expect(interviewer().interrupts).toBe(1);
    expect(interviewer().closed).toBe(false);
    interviewer().calls.ask(question("Who waters them now?"));
    expect(speech.spoken).toEqual([]);
  });

  it("Mute shows every line and speaks none, stopping the one playing", () => {
    const { engine, speech, interviewer, agentEntries } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));
    speech.heard = 3;

    engine.setVoiceMuted(true);
    expect(speech.playing).toBeNull();
    expect(engine.viewModel().voice.speech.muted).toBe(true);

    engine.typedTurn("Me");
    interviewer().calls.ask(question("Indoor plants or garden?"));
    interviewer().calls.reply("Noted.");
    expect(speech.spoken).toEqual(["Who waters them now?"]);
    expect(agentEntries().map((e) => e.text)).toEqual(["Who", "Indoor plants or garden?", "Noted."]);

    engine.setVoiceMuted(false);
    engine.typedTurn("Garden");
    interviewer().calls.ask(question("Which phone?"));
    expect(speech.spoken.at(-1)).toBe("Which phone?");
  });

  it("stops the voice when the owner leaves the Session", () => {
    const { engine, speech, interviewer } = setUp();
    interviewer().calls.ask(question("Who waters them now?"));

    engine.showProjectHome();

    expect(speech.playing).toBeNull();
  });
});

describe("voice out: the Azure Speech key", () => {
  it("keeps the key trimmed and the region in lower case, and ignores a blank key or a region that is not a name", () => {
    const { engine, fakes } = setUp();

    engine.setAzureSpeechKey("   ", "eastus");
    engine.setAzureSpeechKey("az-key", "east us");
    engine.setAzureSpeechKey("az-key", "evil.example.com/");
    expect(fakes.keys.azureSpeechKey).toBeUndefined();

    engine.setAzureSpeechKey("  az-key \n", " EastUS ");
    expect(fakes.keys.azureSpeechKey).toEqual({ key: "az-key", region: "eastus" });
  });
});
