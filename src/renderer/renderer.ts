// Draws the panes from the view model the agent host sends, and sends typed turns back.
// It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type { JobView, QuestionView, ViewModel } from "../engine/view-model";
import { ENGINE_PORT } from "../shared/ports";

const transcript = document.getElementById("transcript") as HTMLOListElement;
const form = document.getElementById("turn-form") as HTMLFormElement;
const textBox = document.getElementById("turn-text") as HTMLTextAreaElement;
const notice = document.getElementById("notice") as HTMLParagraphElement;
const byId = (id: string) => document.getElementById(id) as HTMLElement;
const tabs = [
  { tab: byId("tab-questions"), panel: byId("questions") },
  { tab: byId("tab-decisions"), panel: byId("decisions") },
  { tab: byId("tab-activity"), panel: byId("activity") },
];

let engine: MessagePort | undefined;

window.addEventListener("message", (event) => {
  if (event.source !== window || event.data !== ENGINE_PORT) return;
  const [port] = event.ports;
  if (!port) return;
  engine?.close();
  engine = port;
  port.onmessage = (message: MessageEvent<HostMessage>) => {
    if (message.data.type === "view-model") render(message.data.viewModel);
  };
});

function render(viewModel: ViewModel): void {
  const atBottom = transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 4;
  transcript.replaceChildren(
    ...viewModel.interview.entries.map((entry) => {
      const item = document.createElement("li");
      item.className = `entry ${entry.speaker}`;
      item.textContent = entry.text;
      return item;
    }),
  );
  if (atBottom) transcript.scrollTop = transcript.scrollHeight;

  notice.hidden = viewModel.interview.notice === null;
  notice.textContent = viewModel.interview.notice ?? "";

  const { asked, queued } = viewModel.work.questions;
  byId("asked").replaceChildren(...asked.map(questionItem));
  byId("queued").replaceChildren(...queued.map(questionItem));
  byId("asked-head").hidden = asked.length === 0;
  byId("queued-head").hidden = queued.length === 0;
  byId("questions-empty").hidden = asked.length + queued.length > 0;
  byId("question-count").textContent = queued.length > 0 ? String(queued.length) : "";
  const { decisions, activity } = viewModel.work;
  byId("decisions-empty").hidden = decisions.length > 0;
  byId("decision-list").replaceChildren(
    ...decisions.map((decision) => {
      const item = document.createElement("li");
      item.textContent = decision.text;
      return item;
    }),
  );
  byId("job-list").replaceChildren(...activity.map(jobItem));
}

const ROLE_NAMES: Record<JobView["role"], string> = {
  interviewer: "Interviewer",
  background: "Background",
  conductor: "Conductor",
};

/** One Job as the Activity tab shows it: role, Skill and purpose, what happened, its text. */
function jobItem(job: JobView): HTMLLIElement {
  const item = document.createElement("li");
  item.className = `job ${job.status}`;
  const head = document.createElement("p");
  head.className = "job-head";
  const skill = job.skill ? ` · ${job.skill}` : "";
  head.textContent = `${ROLE_NAMES[job.role]}${skill} · ${job.purpose} (${job.status})`;
  const events = document.createElement("ul");
  events.className = "job-events";
  events.replaceChildren(
    ...job.events.map((event) => {
      const line = document.createElement("li");
      line.textContent = event;
      return line;
    }),
  );
  const text = document.createElement("pre");
  text.className = "activity";
  text.textContent = job.text;
  item.append(head, events, text);
  return item;
}

/** One question as the Questions tab shows it: tag, what is asked, recommended answer, long form. */
function questionItem(question: QuestionView): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "question";
  const tag = document.createElement("span");
  tag.className = `tag ${question.tag}`;
  tag.textContent = question.tag;
  const spoken = document.createElement("span");
  spoken.textContent = question.spoken;
  const recommended = document.createElement("p");
  recommended.className = "recommended";
  recommended.textContent = `Recommended: ${question.recommended}`;
  const longForm = document.createElement("p");
  longForm.className = "long-form";
  longForm.textContent = question.longForm;
  item.append(tag, spoken, recommended, longForm);
  return item;
}

for (const { tab, panel } of tabs) {
  tab.addEventListener("click", () => {
    for (const other of tabs) {
      other.tab.setAttribute("aria-selected", String(other.tab === tab));
      other.panel.hidden = other.panel !== panel;
    }
  });
}

function sendTurn(): void {
  const text = textBox.value;
  if (!engine || text.trim() === "") return;
  const message: RendererMessage = { type: "typed-turn", text };
  engine.postMessage(message);
  textBox.value = "";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  sendTurn();
});

textBox.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendTurn();
  }
});
