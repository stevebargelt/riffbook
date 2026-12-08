import type {
  AskedQuestion,
  ConductorCalls,
  Job,
  JobCalls,
  JobFailure,
  QuestionTag,
  RouteResult,
  SessionAdapters,
} from "./adapters";
import type { Playbook } from "./playbook";
import type { DecisionView, InterviewEntry, JobView, QuestionView, ViewModel } from "./view-model";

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

const TAG_ORDER: Record<QuestionTag, number> = { blocking: 0, useful: 1, "nice-to-know": 2 };

const NOT_LOGGED_IN =
  "Riffbook uses your Claude login and found none. Run `claude auth login` in a terminal, then send your turn again.";

const INTERVIEWER_PURPOSE = "interview the owner";
const CONDUCTOR_PURPOSE = "choose the Interviewer and start and stop Jobs";
const MID_TURN = "The owner is still talking: route only at turn end.";

interface Question extends AskedQuestion {
  id: string;
  /** The Job that asked it: only that Job may drop it. */
  owner: number;
  /** Ask order, for oldest-first within a tag. */
  seq: number;
  asked: boolean;
}

interface JobRecord {
  id: number;
  role: JobView["role"];
  skill: string | null;
  purpose: string;
  job: Job;
  status: JobView["status"];
  events: string[];
  text: string;
}

/** Purposes are compared without case, spacing or end punctuation. */
const samePurpose = (a: string, b: string) => {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, "");
  return norm(a) === norm(b);
};

const shortName = (skill: string) => skill.split(":").pop()!;

export function createSessionEngine(adapters: SessionAdapters, playbook: Playbook): SessionEngine {
  const { clock, jobs } = adapters;
  const entries: InterviewEntry[] = [];
  const decisions: DecisionView[] = [];
  const listeners = new Set<(viewModel: ViewModel) => void>();
  const records: JobRecord[] = [];
  let questions: Question[] = [];
  let questionSeq = 0;
  let notice: string | null = null;
  let interviewer: JobRecord | null = null;
  let conductor: JobRecord | null = null;
  let interviewerSkill = playbook.interviewers[0]!;
  let pinned = false;
  /** The owner is mid-turn (between StartOfTurn and EndOfTurn): no routing. */
  let talking = false;
  /** The line that announces a new Interviewer, said before its first question or reply. */
  let announcement: { line: string; for: number } | null = null;
  /** The owner's last turn has not had its one line yet. */
  let owed = false;

  adapters.turnEvents.subscribe((event) => {
    if (event.type === "StartOfTurn") talking = true;
    if (event.type === "EndOfTurn") talking = false;
  });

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
      activity: records.map((r) => ({
        id: `job-${r.id}`,
        role: r.role,
        skill: r.skill,
        purpose: r.purpose,
        status: r.status,
        events: [...r.events],
        text: r.text,
      })),
      decisions: decisions.map((d) => ({ ...d })),
      interviewer: records.length === 0 ? null : { skill: interviewerSkill, pinned },
    },
  });

  const changed = () => {
    for (const listener of listeners) listener(viewModel());
  };

  const say = (speaker: InterviewEntry["speaker"], text: string) => {
    entries.push({ id: `entry-${entries.length + 1}`, speaker, text, at: clock.now() });
  };

  const decide = (text: string) => {
    decisions.push({ id: `decision-${decisions.length + 1}`, text, at: clock.now() });
  };

  const announceBefore = (jobId: number) => {
    if (announcement?.for !== jobId) return;
    say("agent", announcement.line);
    announcement = null;
  };

  /** At the gap after the owner's turn, the top question is shown, once per turn. */
  const askNext = () => {
    const top = waiting()[0];
    if (!owed || !top) return;
    owed = false;
    top.asked = true;
    announceBefore(top.owner);
    say("agent", top.spoken);
  };

  const running = () => records.filter((r) => r.status === "running");

  /** Ends a Job: closes it and drops its questions. */
  const end = (record: JobRecord, status: "stopped" | "failed", event: string) => {
    if (record.status !== "running") return;
    record.status = status;
    record.events.push(event);
    record.job.close();
    questions = questions.filter((q) => q.owner !== record.id);
    if (record === interviewer) interviewer = null;
    if (record === conductor) conductor = null;
    if (announcement?.for === record.id) announcement = null;
  };

  const failureText = (failure: JobFailure) =>
    failure.kind === "not-logged-in" ? "no Claude login" : failure.message;

  const startJob = (role: "interviewer" | "background", skill: string, purpose: string): JobRecord => {
    const id = records.length + 1;
    const record = {} as JobRecord;
    const live = () => record.status === "running";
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
        if (!live() || record !== interviewer) return;
        owed = false;
        announceBefore(id);
        say("agent", spoken);
        changed();
      },
      text(delta) {
        if (!live()) return;
        record.text += delta;
        changed();
      },
      changedCourse(why) {
        if (!live()) return;
        record.events.push(`Changed course: ${why}`);
        changed();
      },
      failed(failure) {
        if (!live()) return;
        const wasInterviewer = record === interviewer;
        end(record, "failed", `Failed: ${failureText(failure)}`);
        if (wasInterviewer)
          notice =
            failure.kind === "not-logged-in"
              ? NOT_LOGGED_IN
              : `The Interviewer stopped: ${failure.message}. Send a turn to start it again.`;
        changed();
      },
    };
    const job = jobs.start({ skill, purpose, interviewer: role === "interviewer" }, calls);
    Object.assign(record, {
      id,
      role,
      skill,
      purpose,
      job,
      status: "running",
      events: ["Started"],
      text: "",
    });
    records.push(record);
    if (role === "interviewer") interviewer = record;
    return record;
  };

  /** What the Conductor is told with each owner turn: where the Session stands. */
  const standing = () => {
    const background = running().filter((r) => r.role === "background");
    return [
      `Interviewer: ${interviewerSkill}${pinned ? " (pinned by the owner)" : ""}`,
      background.length === 0
        ? "Background Jobs: none"
        : `Background Jobs: ${background.map((r) => `${r.skill} for "${r.purpose}"`).join("; ")}`,
    ].join("\n");
  };

  const transcript = () =>
    entries.map((e) => `${e.speaker === "owner" ? "Owner" : "Interviewer"}: ${e.text}`).join("\n");

  const routing = (): string | null => (talking ? MID_TURN : null);

  const switchTo = (skill: string, line: string) => {
    const before = interviewer;
    if (before) end(before, "stopped", `Stopped: the Interviewer is now ${shortName(skill)}`);
    interviewerSkill = skill;
    const record = startJob("interviewer", skill, INTERVIEWER_PURPOSE);
    announcement = { line, for: record.id };
    record.job.sendTurn(`/${skill} The conversation so far:\n${transcript()}`);
  };

  const conductorCalls = (record: JobRecord): ConductorCalls => {
    const live = () => record.status === "running";
    const gone: RouteResult = { ok: false, error: "This Conductor has stopped." };
    const done = (): RouteResult => {
      changed();
      return { ok: true };
    };
    return {
      startJob({ skill, purpose, byOwner }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (!playbook.skills.includes(skill))
          return { ok: false, error: `${skill} is not a Skill the ${playbook.name} Playbook allows.` };
        if (purpose.trim() === "") return { ok: false, error: "A Job needs a stated purpose." };
        const twin = running().find((r) => r.role !== "conductor" && samePurpose(r.purpose, purpose));
        if (twin)
          return { ok: false, error: `A Job for "${twin.purpose}" is already running (${twin.skill}).` };
        const started = startJob("background", skill, purpose.trim());
        started.job.sendTurn(`/${skill} ${purpose.trim()}\n\nThe conversation so far:\n${transcript()}`);
        if (byOwner) decide(`Start ${shortName(skill)}: ${purpose.trim()}`);
        return done();
      },
      stopJob({ purpose, byOwner }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        const target = running().find((r) => r.role === "background" && samePurpose(r.purpose, purpose));
        if (!target) return { ok: false, error: `No background Job for "${purpose}" is running.` };
        end(target, "stopped", byOwner ? "Stopped at the owner's word" : "Stopped by the Conductor");
        if (byOwner) decide(`Stop ${shortName(target.skill!)}: ${target.purpose}`);
        return done();
      },
      switchInterviewer({ skill, line, byOwner }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (!playbook.interviewers.includes(skill))
          return { ok: false, error: `${skill} cannot be Interviewer in the ${playbook.name} Playbook.` };
        if (skill === interviewerSkill && interviewer)
          return { ok: false, error: `${skill} is already the Interviewer.` };
        if (pinned && !byOwner)
          return {
            ok: false,
            error: `The owner pinned ${interviewerSkill}; it is not switched until they release it.`,
          };
        if (byOwner) {
          decide(
            `Interviewer: ${shortName(skill)}${pinned ? ` (pin on ${shortName(interviewerSkill)} released)` : ""}`,
          );
          pinned = false;
        }
        switchTo(skill, line);
        return done();
      },
      pin({ skill, line }) {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (skill !== null && skill !== interviewerSkill) {
          if (!playbook.interviewers.includes(skill))
            return { ok: false, error: `${skill} cannot be Interviewer in the ${playbook.name} Playbook.` };
          switchTo(skill, line);
        }
        pinned = true;
        decide(`Pin the Interviewer: ${shortName(interviewerSkill)}`);
        return done();
      },
      unpin() {
        if (!live()) return gone;
        const refused = routing();
        if (refused) return { ok: false, error: refused };
        if (!pinned) return { ok: false, error: "The Interviewer is not pinned." };
        pinned = false;
        decide(`Release the pin on ${shortName(interviewerSkill)}`);
        return done();
      },
      text(delta) {
        if (!live()) return;
        record.text += delta;
        changed();
      },
      failed(failure) {
        if (!live()) return;
        end(record, "failed", `Failed: ${failureText(failure)}`);
        changed();
      },
    };
  };

  const startConductor = (): JobRecord => {
    const record = {
      id: records.length + 1,
      role: "conductor",
      skill: null,
      purpose: CONDUCTOR_PURPOSE,
      status: "running",
      events: ["Started"],
      text: "",
    } as JobRecord;
    record.job = jobs.startConductor(conductorCalls(record));
    records.push(record);
    conductor = record;
    record.job.sendTurn(
      [
        `The ${playbook.name} Playbook.`,
        `Skills it allows: ${playbook.skills.join(", ")}`,
        `Skills that may be Interviewer: ${playbook.interviewers.join(", ")}`,
        `Route: ${playbook.route.map((s) => `${s.step} (${s.skills.join(", ") || "the agent runner"})`).join(" → ")}`,
      ].join("\n"),
    );
    return record;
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
      else
        startJob("interviewer", interviewerSkill, INTERVIEWER_PURPOSE).job.sendTurn(
          `/${interviewerSkill} ${turn}`,
        );
      for (const record of running()) if (record.role === "background") record.job.sendTurn(turn);
      (conductor ?? startConductor()).job.sendTurn(`${standing()}\n\nThe owner's turn: ${turn}`);
      changed();
    },
    viewModel,
    onViewModel(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
