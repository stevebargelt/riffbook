import type {
  AskedQuestion,
  Job,
  JobCalls,
  JobFailure,
  QuestionTag,
  SessionAdapters,
  TurnEvent,
} from "./adapters";
import type { InterviewEntry, MicState, QuestionView, ViewModel, VoiceSettings } from "./view-model";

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

/** The Skill the Interviewer starts on, until the Playbook names it. */
const STARTING_INTERVIEWER = "mattpocock-skills:grilling";

const TAG_ORDER: Record<QuestionTag, number> = { blocking: 0, useful: 1, "nice-to-know": 2 };

const NOT_LOGGED_IN =
  "Riffbook uses your Claude login and found none. Run `claude auth login` in a terminal, then send your turn again.";

interface Question extends AskedQuestion {
  id: string;
  /** The Job that asked it: only that Job may drop it. */
  owner: number;
  /** Ask order, for oldest-first within a tag. */
  seq: number;
  asked: boolean;
}

export function createSessionEngine(adapters: SessionAdapters): SessionEngine {
  const { clock, jobs, turnEvents, keys } = adapters;
  const entries: InterviewEntry[] = [];
  const listeners = new Set<(viewModel: ViewModel) => void>();
  let questions: Question[] = [];
  let questionSeq = 0;
  let activity = "";
  let notice: string | null = null;
  let interviewer: { job: Job; id: number } | null = null;
  let jobSeq = 0;
  /** The owner's last turn has not had its one line yet. */
  let owed = false;

  let settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, keyterms: [] };
  const mic = { muted: false, mode: "open" as MicState["mode"], holding: false };

  // A spoken turn can run across several Flux turns: `held` is the words of those Flux
  // has ended while the hold runs, `speaking` the words of the Flux turn under way.
  let held = "";
  let speaking = "";
  let cancelHold: (() => void) | undefined;
  /** After "go ahead", Flux's own end of that turn is ignored. */
  let forced = false;

  const liveWords = () => join(held, speaking);
  const micLive = () => !mic.muted && (mic.mode === "open" || mic.holding);

  const view = (q: Question): QuestionView => ({
    id: q.id,
    spoken: q.spoken,
    tag: q.tag,
    recommended: q.recommended,
    longForm: q.longForm,
  });
  const waiting = () =>
    questions.filter((q) => !q.asked).sort((a, b) => TAG_ORDER[a.tag] - TAG_ORDER[b.tag] || a.seq - b.seq);

  const viewModel = (): ViewModel => ({
    interview: { entries: entries.map((entry) => ({ ...entry })), live: liveWords(), notice },
    voice: {
      settings: { ...settings, keyterms: [...settings.keyterms] },
      mic: { ...mic, live: micLive() },
      hasDeepgramKey: keys.hasDeepgramKey(),
    },
    work: {
      questions: { asked: questions.filter((q) => q.asked).map(view), queued: waiting().map(view) },
      activity,
    },
  });

  const changed = () => {
    for (const listener of listeners) listener(viewModel());
  };

  const say = (speaker: InterviewEntry["speaker"], text: string) => {
    entries.push({ id: `entry-${entries.length + 1}`, speaker, text, at: clock.now() });
  };

  /** At the gap after the owner's turn, the top question is shown, once per turn. */
  const askNext = () => {
    const top = waiting()[0];
    if (!owed || !top) return;
    owed = false;
    top.asked = true;
    say("agent", top.spoken);
  };

  const startInterviewer = (): Job => {
    const id = ++jobSeq;
    const live = () => interviewer?.id === id;
    const calls: JobCalls = {
      ask(question) {
        const asked: Question = {
          ...question,
          id: `q${++questionSeq}`,
          owner: id,
          seq: questionSeq,
          asked: false,
        };
        if (!live()) return { id: asked.id };
        questions.push(asked);
        askNext();
        changed();
        return { id: asked.id };
      },
      drop(questionId) {
        const question = questions.find((q) => q.id === questionId && q.owner === id);
        if (!live() || !question)
          return { ok: false, error: `${questionId} is not one of your open questions.` };
        questions = questions.filter((q) => q !== question);
        changed();
        return { ok: true };
      },
      reply(spoken) {
        if (!live()) return;
        owed = false;
        say("agent", spoken);
        changed();
      },
      text(delta) {
        if (!live()) return;
        activity += delta;
        changed();
      },
      failed(failure) {
        if (!live()) return;
        stopInterviewer(failure);
        changed();
      },
    };
    const job = jobs.start({ skill: STARTING_INTERVIEWER, interviewer: true }, calls);
    interviewer = { job, id };
    return job;
  };

  const stopInterviewer = (failure: JobFailure) => {
    if (!interviewer) return;
    const { job, id } = interviewer;
    interviewer = null;
    job.close();
    questions = questions.filter((q) => q.owner !== id);
    notice =
      failure.kind === "not-logged-in"
        ? NOT_LOGGED_IN
        : `The Interviewer stopped: ${failure.message}. Send a turn to start it again.`;
  };

  /** Typed and spoken turns alike end here: the first starts the Interviewer, later ones go to it. */
  const finishTurn = (text: string) => {
    const turn = text.trim();
    if (turn === "") return;
    say("owner", turn);
    notice = null;
    owed = true;
    askNext();
    if (interviewer) interviewer.job.sendTurn(turn);
    else startInterviewer().sendTurn(`/${STARTING_INTERVIEWER} ${turn}`);
  };

  const stopHold = () => {
    cancelHold?.();
    cancelHold = undefined;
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
        // Only a running Interviewer hears live words; the first turn starts it.
        interviewer?.job.sendLiveWords(liveWords());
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
