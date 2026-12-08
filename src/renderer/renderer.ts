// Draws the panes from the view model the agent host sends, and sends typed turns back.
// It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type { ViewModel } from "../engine/view-model";
import { ENGINE_PORT } from "../shared/ports";

const transcript = document.getElementById("transcript") as HTMLOListElement;
const form = document.getElementById("turn-form") as HTMLFormElement;
const textBox = document.getElementById("turn-text") as HTMLTextAreaElement;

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
