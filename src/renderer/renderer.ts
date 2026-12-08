// Draws the panes from the view model the agent host sends, and sends back what the owner
// does: typed turns, mic audio, mic controls, voice settings and their Deepgram key.
// It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type { QuestionView, ViewModel } from "../engine/view-model";
import { ENGINE_PORT } from "../shared/ports";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const transcript = byId<HTMLOListElement>("transcript");
const liveLine = byId<HTMLParagraphElement>("live");
const form = byId<HTMLFormElement>("turn-form");
const textBox = byId<HTMLTextAreaElement>("turn-text");
const notice = byId<HTMLParagraphElement>("notice");
const micState = byId<HTMLSpanElement>("mic-state");
const micStart = byId<HTMLButtonElement>("mic-start");
const micMute = byId<HTMLButtonElement>("mic-mute");
const holdMode = byId<HTMLInputElement>("mic-hold-mode");
const talkButton = byId<HTMLButtonElement>("mic-talk");
const keyForm = byId<HTMLFormElement>("key-form");
const keyBox = byId<HTMLInputElement>("deepgram-key");
const keyLabel = byId<HTMLLabelElement>("key-label");
const holdBox = byId<HTMLInputElement>("hold");
const thresholdBox = byId<HTMLInputElement>("threshold");
const keytermsBox = byId<HTMLInputElement>("keyterms");
const tabs = [
  { tab: byId("tab-questions"), panel: byId("questions") },
  { tab: byId("tab-activity"), panel: byId("activity") },
];

/** The talk key for hold-to-talk, when the focus is not in a text field. */
const TALK_KEY = "`";

let engine: MessagePort | undefined;
let current: ViewModel | undefined;
let capturing = false;

// Audio frames are copied, not transferred: 2.5 KB each, and a port to a utilityProcess
// is only sure to carry MessagePorts in its transfer list.
const send = (message: RendererMessage) => engine?.postMessage(message);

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
  current = viewModel;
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
  liveLine.textContent = viewModel.interview.live;

  const { mic, settings, hasDeepgramKey } = viewModel.voice;
  micState.textContent = !capturing
    ? "Mic off"
    : !hasDeepgramKey
      ? "No Deepgram key"
      : mic.muted
        ? "Mic muted"
        : mic.live
          ? "Listening"
          : "Hold to talk";
  micState.classList.toggle("live", capturing && hasDeepgramKey && mic.live);
  micStart.hidden = capturing;
  micMute.setAttribute("aria-pressed", String(mic.muted));
  micMute.textContent = mic.muted ? "Unmute" : "Mute";
  holdMode.checked = mic.mode === "hold-to-talk";
  talkButton.hidden = mic.mode !== "hold-to-talk";
  talkButton.setAttribute("aria-pressed", String(mic.holding));
  keyLabel.textContent = hasDeepgramKey ? "Deepgram key (saved)" : "Deepgram key";
  const editing = document.activeElement;
  if (editing !== holdBox) holdBox.value = String(settings.holdMs / 1000);
  if (editing !== thresholdBox) thresholdBox.value = String(settings.eotThreshold);
  if (editing !== keytermsBox) keytermsBox.value = settings.keyterms.join(", ");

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

// ---- the mic: 16 kHz mono, echo-cancelled, 80 ms linear16 frames from the worklet ----

async function startMic(): Promise<void> {
  if (capturing) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const context = new AudioContext({ sampleRate: 16_000 });
    await context.audioWorklet.addModule("mic-worklet.js");
    const frames = new AudioWorkletNode(context, "mic-frames");
    frames.port.onmessage = (event: MessageEvent<ArrayBuffer>) => send({ type: "audio", frame: event.data });
    context.createMediaStreamSource(stream).connect(frames);
    await context.resume();
    capturing = true;
  } catch (error) {
    micState.textContent = `Mic unavailable: ${(error as Error).message}`;
    return;
  }
  if (current) render(current);
}

micStart.addEventListener("click", () => void startMic());
micMute.addEventListener("click", () => send({ type: "mic", change: { muted: !current?.voice.mic.muted } }));
holdMode.addEventListener("change", () =>
  send({ type: "mic", change: { mode: holdMode.checked ? "hold-to-talk" : "open", holding: false } }),
);

const holding = (on: boolean) => {
  if (current?.voice.mic.holding !== on) send({ type: "mic", change: { holding: on } });
};
talkButton.addEventListener("pointerdown", () => holding(true));
talkButton.addEventListener("pointerup", () => holding(false));
talkButton.addEventListener("pointerleave", () => holding(false));
const inTextField = (target: EventTarget | null) =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
window.addEventListener("keydown", (event) => {
  if (event.key === TALK_KEY && current?.voice.mic.mode === "hold-to-talk" && !inTextField(event.target)) {
    event.preventDefault();
    if (!event.repeat) holding(true);
  }
});
window.addEventListener("keyup", (event) => {
  if (event.key === TALK_KEY) holding(false);
});
window.addEventListener("blur", () => holding(false));

// ---- settings and the key ----

keyForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (keyBox.value.trim() === "") return;
  send({ type: "deepgram-key", key: keyBox.value });
  keyBox.value = "";
});
holdBox.addEventListener("change", () =>
  send({ type: "settings", change: { holdMs: Math.round(Number(holdBox.value) * 1000) } }),
);
thresholdBox.addEventListener("change", () =>
  send({ type: "settings", change: { eotThreshold: Number(thresholdBox.value) } }),
);
keytermsBox.addEventListener("change", () =>
  send({ type: "settings", change: { keyterms: keytermsBox.value.split(",") } }),
);

// ---- typed turns ----

function sendTurn(): void {
  const text = textBox.value;
  if (!engine || text.trim() === "") return;
  send({ type: "typed-turn", text });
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

// The mic is open for the whole sitting; "Start mic" is there if the system blocks it now.
void startMic();
