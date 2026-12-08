import type { AskedQuestion, Job, JobCalls, JobFailure, QuestionTag, SessionAdapters } from "./adapters";
import type { InterviewEntry, QuestionView, ViewModel } from "./view-model";

/**
 * The Session engine: every rule of a Session, behind this interface. The agent host
 * drives it with what the owner does and renders what it reports through `onViewModel`.
 */
export interface SessionEngine {
  /** The owner typed a turn and sent it. Blank turns are ignored. */
  typedTurn(text: string): void;
  /** A copy of what the panes should show now. */
  viewModel(): ViewModel;
  /** Calls `listener` with the new view model after each change, until unsubscribed. */
  onViewModel(listener: (viewModel: ViewModel) => void): () => void;
}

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
  const { clock, jobs } = adapters;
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
    interview: { entries: entries.map((entry) => ({ ...entry })), notice },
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

  return {
    typedTurn(text) {
      const turn = text.trim();
      if (turn === "") return;
      say("owner", turn);
      notice = null;
      owed = true;
      askNext();
      if (interviewer) interviewer.job.sendTurn(turn);
      else startInterviewer().sendTurn(`/${STARTING_INTERVIEWER} ${turn}`);
      changed();
    },
    viewModel,
    onViewModel(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
