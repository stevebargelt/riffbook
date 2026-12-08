// Fakes for every adapter, for tests that drive the Session engine from outside.
// Each records what the engine asked of it and behaves like the real one where it matters.

import type {
  Clock,
  IssueTracker,
  Jobs,
  Keys,
  NewIssue,
  PrototypeRunner,
  SessionAdapters,
  Speech,
  TurnDetection,
  TurnEvent,
  TurnEvents,
} from "./adapters";

/** A clock that moves only when the test calls `advance`, firing due timers in order. */
export class FakeClock implements Clock {
  private time: number;
  private nextId = 0;
  private timers: Array<{ id: number; due: number; callback: () => void }> = [];

  constructor(startAt: number) {
    this.time = startAt;
  }

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): () => void {
    const id = this.nextId++;
    // A negative delay fires at once, as the real clock's `setTimeout` treats it.
    this.timers.push({ id, due: this.time + Math.max(0, ms), callback });
    return () => {
      this.timers = this.timers.filter((timer) => timer.id !== id);
    };
  }

  advance(ms: number): void {
    const until = this.time + ms;
    for (;;) {
      const due = this.timers
        .filter((timer) => timer.due <= until)
        .sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.due;
      due.callback();
    }
    this.time = until;
  }
}

/**
 * Flux, played by the test: it emits the turn events, and records the audio, the
 * `ForceEndTurn`s and the tuning the engine sends.
 */
export class FakeTurnEvents implements TurnEvents {
  private handlers = new Set<(event: TurnEvent) => void>();
  readonly audio: ArrayBuffer[] = [];
  forcedEnds = 0;
  readonly configured: TurnDetection[] = [];

  subscribe(handler: (event: TurnEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  emit(event: TurnEvent): void {
    for (const handler of this.handlers) handler(event);
  }

  sendAudio(frame: ArrayBuffer): void {
    this.audio.push(frame);
  }

  forceEndTurn(): void {
    this.forcedEnds++;
  }

  configure(detection: TurnDetection): void {
    this.configured.push({ ...detection, keyterms: [...detection.keyterms] });
  }
}

/** Holds the key in memory, as the real store holds it on disk. */
export class FakeKeys implements Keys {
  deepgramKey: string | undefined;

  hasDeepgramKey(): boolean {
    return this.deepgramKey !== undefined;
  }

  setDeepgramKey(key: string): void {
    this.deepgramKey = key;
  }
}

export class FakeSpeech implements Speech {
  readonly spoken: string[] = [];
  stops = 0;

  speak(text: string): void {
    this.spoken.push(text);
  }

  stop(): void {
    this.stops++;
  }
}

export class FakeJobs implements Jobs {
  readonly turns: string[] = [];
  readonly liveWords: string[] = [];

  sendTurn(text: string): void {
    this.turns.push(text);
  }

  sendLiveWords(text: string): void {
    this.liveWords.push(text);
  }
}

/** Numbers issues from 1, as a new GitHub repo would. */
export class FakeIssueTracker implements IssueTracker {
  readonly issues: Array<NewIssue & { number: number }> = [];

  async createIssue(issue: NewIssue): Promise<{ number: number }> {
    const number = this.issues.length + 1;
    this.issues.push({ number, ...issue, labels: [...issue.labels] });
    return { number };
  }
}

export class FakePrototypeRunner implements PrototypeRunner {
  readonly running = new Set<string>();

  start(purpose: string): void {
    this.running.add(purpose);
  }

  stop(purpose: string): void {
    this.running.delete(purpose);
  }
}

export function createFakeAdapters(options: { startAt: number }) {
  const clock = new FakeClock(options.startAt);
  const turnEvents = new FakeTurnEvents();
  const keys = new FakeKeys();
  const speech = new FakeSpeech();
  const jobs = new FakeJobs();
  const issues = new FakeIssueTracker();
  const prototypes = new FakePrototypeRunner();
  const adapters: SessionAdapters = { clock, turnEvents, keys, speech, jobs, issues, prototypes };
  return { adapters, clock, turnEvents, keys, speech, jobs, issues, prototypes };
}
