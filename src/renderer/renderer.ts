// Draws the panes from the view model the agent host sends, and sends typed turns back.
// It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type { QuestionView, ViewModel } from "../engine/view-model";
import { ENGINE_PORT } from "../shared/ports";

const transcript = document.getElementById("transcript") as HTMLOListElement;
const form = document.getElementById("turn-form") as HTMLFormElement;
const textBox = document.getElementById("turn-text") as HTMLTextAreaElement;
const notice = document.getElementById("notice") as HTMLParagraphElement;
const byId = (id: string) => document.getElementById(id) as HTMLElement;
const tabs = [
  { tab: byId("tab-questions"), panel: byId("questions") },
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
  byId("activity-text").textContent = viewModel.work.activity;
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
