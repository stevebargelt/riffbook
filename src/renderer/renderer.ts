// Draws the screens from the view model the agent host sends, and sends what the owner does
// back: moves between screens, typed turns, mic audio, mic controls, voice settings and their
// Deepgram key. It never sees raw agent events, and sets all text as text, never as HTML.

import type { HostMessage, RendererMessage } from "../agent-host/renderer-link";
import type {
  BuildRow,
  ConfirmView,
  JobView,
  KeyStatus,
  Picked,
  QuestionView,
  Screen,
  SessionSummary,
  ViewModel,
} from "../engine/view-model";
import { ENGINE_PORT, WEB_VIEW } from "../shared/ports";

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const crumbs = byId("crumbs");
const screens = {
  projects: byId("projects-screen"),
  project: byId("project-screen"),
  "new-project": byId("new-project-screen"),
  adopt: byId("adopt-screen"),
  session: byId("session-screen"),
};
const projectList = byId<HTMLUListElement>("project-list");
const projectName = byId<HTMLHeadingElement>("project-name");
const sessionList = byId<HTMLUListElement>("session-list");
const noSessions = byId<HTMLParagraphElement>("no-sessions");
const transcript = byId<HTMLOListElement>("transcript");
const liveLine = byId<HTMLParagraphElement>("live");
const form = byId<HTMLFormElement>("turn-form");
const textBox = byId<HTMLTextAreaElement>("turn-text");
const sendButton = form.querySelector("button") as HTMLButtonElement;
const notice = byId<HTMLParagraphElement>("notice");
const micState = byId<HTMLSpanElement>("mic-state");
const micStart = byId<HTMLButtonElement>("mic-start");
const micMute = byId<HTMLButtonElement>("mic-mute");
const holdMode = byId<HTMLButtonElement>("mic-hold-mode");
const pauseButton = byId<HTMLButtonElement>("pause");
const controlsStatus = byId<HTMLParagraphElement>("controls-status");
const talkButton = byId<HTMLButtonElement>("mic-talk");
const hushButton = byId<HTMLButtonElement>("voice-hush");
const skipButton = byId<HTMLButtonElement>("voice-skip");
const voiceMute = byId<HTMLButtonElement>("voice-mute");
const pickButton = byId<HTMLButtonElement>("pick");
const chip = byId<HTMLParagraphElement>("chip");
const voiceSettings = byId<HTMLDialogElement>("voice-settings");
const keyForm = byId<HTMLFormElement>("key-form");
const keyBox = byId<HTMLInputElement>("deepgram-key");
const keyLabel = byId<HTMLLabelElement>("key-label");
const azureForm = byId<HTMLFormElement>("azure-form");
const azureKeyBox = byId<HTMLInputElement>("azure-key");
const azureRegionBox = byId<HTMLInputElement>("azure-region");
const azureLabel = byId<HTMLLabelElement>("azure-label");
const holdBox = byId<HTMLInputElement>("hold");
const thresholdBox = byId<HTMLInputElement>("threshold");
const keytermsBox = byId<HTMLInputElement>("keyterms");
const newProjectForm = byId<HTMLFormElement>("new-project-form");
const newProjectName = byId<HTMLInputElement>("new-project-name");
const newProjectWhat = byId<HTMLInputElement>("new-project-what");
const createButton = byId<HTMLButtonElement>("new-project-create");
const changeNameButton = byId<HTMLButtonElement>("new-project-back");
const sessionScreen = byId("session-screen");
const prototypeList = byId<HTMLOListElement>("prototype-list");
const webFrame = byId("web-frame");
const workPane = document.querySelector<HTMLElement>(".pane.work")!;
const tabs = [
  { tab: byId("tab-questions"), panel: byId("questions") },
  { tab: byId("tab-decisions"), panel: byId("decisions") },
  { tab: byId("tab-activity"), panel: byId("activity") },
  { tab: byId("tab-spec"), panel: byId("spec") },
  { tab: byId("tab-build"), panel: byId("build") },
];

/** The folder on the adopt screen, for its "Open the Project" button. */
let adoptPath = "";
/** The talk key for hold-to-talk, when the focus is not in a text field. */
const TALK_KEY = "`";
/** The kind of screen last drawn, to tell arriving on a screen from redrawing it. */
let shown: Screen["kind"] | undefined;

let engine: MessagePort | undefined;
let current: ViewModel | undefined;
let capturing = false;
/** Why the mic could not start, shown until it does. */
let micError: string | undefined;

// Audio frames are copied, not transferred: 2.5 KB each, and a port to a utilityProcess
// is only sure to carry MessagePorts in its transfer list.
const send = (message: RendererMessage) => engine?.postMessage(message);
const voiceOut = voicePlayer();

window.addEventListener("message", (event) => {
  if (event.source !== window || event.data !== ENGINE_PORT) return;
  const [port] = event.ports;
  if (!port) return;
  engine?.close();
  engine = port;
  voiceOut.stop();
  port.onmessage = (message: MessageEvent<HostMessage>) => {
    const data = message.data;
    switch (data.type) {
      case "view-model":
        return render(data.viewModel);
      case "speech-audio":
        return voiceOut.audio(data.line, data.pcm);
      case "speech-end":
        return voiceOut.end(data.line);
      case "speech-cue":
        return voiceOut.cue();
      case "speech-stop":
        return voiceOut.stop();
    }
  };
});

/**
 * Plays the agent's voice: 16 kHz mono linear16 pieces, scheduled back to back, and says
 * `speech-played` once a line's last piece has played. Headphones are the v1 default, so the
 * mic's echo cancellation is all that keeps the voice out of the transcript.
 */
function voicePlayer() {
  let context: AudioContext | undefined;
  let sources: AudioScheduledSourceNode[] = [];
  /** When the next piece starts, on the context's clock. */
  let nextAt = 0;
  let line = 0;
  let cueTimer: number | undefined;
  const audioContext = () =>
    (context ??= new AudioContext({ sampleRate: 16_000, latencyHint: "interactive" }));

  const stop = () => {
    for (const source of sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // never started
      }
    }
    sources = [];
    nextAt = 0;
    line = 0;
    if (cueTimer !== undefined) window.clearInterval(cueTimer);
    cueTimer = undefined;
  };

  /** A soft tone, rising and falling over 600 ms. */
  const blip = () => {
    const ctx = audioContext();
    const tone = ctx.createOscillator();
    const gain = ctx.createGain();
    tone.frequency.value = 392;
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.04, ctx.currentTime + 0.3);
    gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.6);
    tone.connect(gain).connect(ctx.destination);
    tone.start();
    tone.stop(ctx.currentTime + 0.6);
    sources.push(tone);
    tone.onended = () => (sources = sources.filter((s) => s !== tone));
  };

  return {
    audio(id: number, pcm: ArrayBuffer) {
      if (id !== line) {
        stop();
        line = id;
      }
      const ctx = audioContext();
      const samples = new Int16Array(pcm);
      const buffer = ctx.createBuffer(1, samples.length, 16_000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 32_768;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      nextAt = Math.max(nextAt, ctx.currentTime);
      source.start(nextAt);
      nextAt += buffer.duration;
      sources.push(source);
      source.onended = () => (sources = sources.filter((s) => s !== source));
    },
    end(id: number) {
      if (id !== line) return;
      const last = sources.at(-1);
      if (!last) return send({ type: "speech-played", line: id });
      last.onended = () => {
        sources = sources.filter((s) => s !== last);
        if (line === id) send({ type: "speech-played", line: id });
      };
    },
    cue() {
      stop();
      blip();
      cueTimer = window.setInterval(blip, 1_200);
    },
    stop,
  };
}

function render(viewModel: ViewModel): void {
  current = viewModel;
  const { screen } = viewModel;
  // The Web view shows the prototype the engine says is shown, laid over its pane once this draw is done.
  webUrl = screen.kind === "session" ? (screen.web.prototypes.find((p) => p.shown)?.url ?? null) : null;
  webPicking = screen.kind === "session" && screen.interview.pointing.picking;
  queueMicrotask(placeWebView);
  for (const [kind, element] of Object.entries(screens)) element.hidden = kind !== screen.kind;
  if (screen.kind !== "session" && voiceSettings.open) voiceSettings.close();
  renderCrumbs(screen);
  const arrived = shown !== screen.kind;
  shown = screen.kind;
  switch (screen.kind) {
    case "projects":
      return projectList.replaceChildren(
        ...screen.projects.map((project) =>
          listButton(project.name, project.path, { type: "pick-project", path: project.path }),
        ),
      );
    case "project":
      projectName.textContent = screen.project.name;
      noSessions.hidden = screen.sessions.length > 0;
      // Building now: read-only, the same rows as each Session's Build tab.
      byId("building-now").hidden = screen.building.length === 0;
      byId("building-list").replaceChildren(
        ...screen.building.flatMap(({ title, rows }) => {
          const head = document.createElement("h3");
          head.className = "building-session";
          head.textContent = title;
          const list = document.createElement("ol");
          list.className = "build-rows";
          list.replaceChildren(...rows.map(buildItem));
          return [head, list];
        }),
      );
      return sessionList.replaceChildren(...screen.sessions.map(sessionRow));
    case "new-project":
      return renderNewProject(screen, arrived);
    case "adopt":
      return renderAdopt(screen);
    case "session":
      return renderSession(screen, viewModel.voice);
  }
}

/** The prototype the Web view shows, if any, and where it last told the main process to put it. */
let webUrl: string | null = null;
let webPlaced = "";
/** Pick mode is on: the prototype's pick overlay picks the element clicked. */
let webPicking = false;

/**
 * Tells the main process, through the preload, which prototype to lay over the Web view's pane
 * and where, or that none shows; only when that changes, so the page is never moved for nothing.
 */
function placeWebView(): void {
  const { x, y, width, height } = webFrame.getBoundingClientRect();
  const showing = webUrl !== null && width > 0 && height > 0;
  const message = {
    type: WEB_VIEW,
    url: showing ? webUrl : null,
    bounds: showing ? { x, y, width, height } : null,
    picking: showing && webPicking,
  };
  const placed = JSON.stringify(message);
  if (placed === webPlaced) return;
  webPlaced = placed;
  window.postMessage(message, "*");
}

// The page follows the layout: its pane resizing (the rail opening or closing, the prototype list
// above it growing), the Work pane beside it resizing (which moves the pane's left edge), and the window.
const layoutWatch = new ResizeObserver(placeWebView);
layoutWatch.observe(webFrame);
layoutWatch.observe(workPane);
window.addEventListener("resize", placeWebView);

/** `Projects › Project › Session`: each crumb but the last goes back to its screen. */
function renderCrumbs(screen: Screen): void {
  const parts: Array<[string, RendererMessage]> = [["Projects", { type: "show-projects" }]];
  if (screen.kind === "new-project") parts.push(["New project", { type: "new-project" }]);
  if (screen.kind === "adopt") parts.push(["Adopt repo", { type: "show-projects" }]);
  if (screen.kind === "project" || screen.kind === "session") {
    parts.push([screen.project.name, { type: "show-project" }]);
  }
  if (screen.kind === "session") parts.push([sessionLabel(screen.session), { type: "show-project" }]);
  crumbs.replaceChildren(
    ...parts.flatMap(([label, message], index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.disabled = index === parts.length - 1;
      button.addEventListener("click", () => send(message));
      if (index === 0) return [button];
      const separator = document.createElement("span");
      separator.textContent = "›";
      return [separator, button];
    }),
  );
}

function sessionRow(session: SessionSummary): HTMLLIElement {
  const item = listButton(session.title, sessionLabel(session), { type: "open-session", id: session.id });
  const state = document.createElement("span");
  state.className = `state ${session.state}`;
  state.textContent = `${session.state} · ${session.state === "Done" ? "Read" : "Continue"}`;
  item.querySelector("button")!.append(state);
  return item;
}

function listButton(label: string, detail: string, message: RendererMessage): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  const name = document.createElement("span");
  name.textContent = label;
  const extra = document.createElement("span");
  extra.className = "detail";
  extra.textContent = detail;
  button.append(name, extra);
  button.addEventListener("click", () => send(message));
  item.append(button);
  return item;
}

function sessionLabel(session: SessionSummary): string {
  return `Session ${new Date(session.startedAt).toLocaleString()}`;
}

/**
 * The name and what it is, then the on-screen confirm of what one click creates. Nothing is
 * created by voice.
 */
function renderNewProject(screen: Extract<Screen, { kind: "new-project" }>, arrived: boolean): void {
  const named = screen.confirm !== null;
  // While the owner is typing, their text stays; otherwise the box shows the engine's name.
  if (arrived || named || screen.creating) {
    newProjectName.value = screen.name;
    newProjectWhat.value = screen.whatItIs;
  }
  newProjectName.disabled = newProjectWhat.disabled = named || screen.creating;
  byId("new-project-next").hidden = named;
  const error = byId("new-project-error");
  error.hidden = screen.error === null;
  error.textContent = screen.error ?? "";
  byId("new-project-confirm").hidden = !named;
  byId("confirm-name").textContent = screen.name;
  byId("confirm-what").textContent = screen.confirm?.whatItIs ?? "";
  byId("confirm-path").textContent = screen.confirm?.path ?? "";
  createButton.disabled = changeNameButton.disabled = screen.creating;
  createButton.textContent = screen.creating ? "Creating…" : "Create public repo";
  if (arrived) newProjectName.focus();
}

/** The adopt confirm, then the installer's pull request and the owner's checklist. Nothing is adopted by voice. */
function renderAdopt(screen: Extract<Screen, { kind: "adopt" }>): void {
  adoptPath = screen.project.path;
  byId("adopt-name").textContent = screen.project.name;
  byId("adopt-path").textContent = screen.project.path;
  const error = byId("adopt-error");
  error.hidden = screen.error === null;
  error.textContent = screen.error ?? "";
  byId("adopt-confirm").hidden = screen.remote === null || screen.adopted !== null;
  byId("adopt-remote").textContent = screen.remote ?? "";
  const go = byId<HTMLButtonElement>("adopt-go");
  go.disabled = screen.adopting;
  go.textContent = screen.adopting ? "Adopting…" : "Adopt repo";
  const { adopted } = screen;
  byId("adopt-done").hidden = adopted === null;
  byId("adopt-pr-line").hidden = !adopted?.prUrl;
  byId("adopt-no-pr").hidden = !adopted || adopted.prUrl !== null;
  byId("adopt-pr").textContent = adopted?.prUrl ?? "";
  byId("adopt-checklist").replaceChildren(
    ...(adopted?.checklist ?? []).map((item) => {
      const li = document.createElement("li");
      li.textContent = item;
      return li;
    }),
  );
  byId("adopt-output").textContent = adopted?.output ?? "";
}

function renderSession(screen: Extract<Screen, { kind: "session" }>, voice: ViewModel["voice"]): void {
  const atBottom = transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 4;
  transcript.replaceChildren(
    ...screen.interview.entries.map((entry) => {
      const item = document.createElement("li");
      item.className = `entry ${entry.speaker}${entry.cut ? " cut" : ""}`;
      item.textContent = entry.text;
      if (entry.pick) {
        const pick = document.createElement("span");
        pick.className = "entry-pick";
        pick.textContent = pickLabel(entry.pick);
        pick.title = "What you pointed at with this turn";
        item.prepend(pick);
      }
      if (entry.cut) item.title = "You cut this line off here";
      return item;
    }),
  );
  if (atBottom) transcript.scrollTop = transcript.scrollHeight;
  // The Web view: a rail until a prototype's dev server answers, then the widest column.
  sessionScreen.classList.toggle("web-open", screen.web.prototypes.length > 0);
  // With two or more, a tab strip by purpose: a click switches; the others keep running.
  const { prototypes } = screen.web;
  prototypeList.classList.toggle("tabs", prototypes.length > 1);
  prototypeList.replaceChildren(
    ...prototypes.map((prototype) => {
      const item = document.createElement("li");
      if (prototypes.length === 1) {
        item.textContent = `${prototype.purpose}: ${prototype.url}`;
        return item;
      }
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "prototype-tab";
      tab.textContent = prototype.purpose;
      tab.title = prototype.url;
      tab.setAttribute("aria-pressed", String(prototype.shown));
      tab.addEventListener("click", () => send({ type: "show-prototype", purpose: prototype.purpose }));
      item.append(tab);
      return item;
    }),
  );
  liveLine.textContent = screen.interview.live;
  textBox.disabled = sendButton.disabled = screen.session.readOnly;
  textBox.placeholder = screen.session.readOnly
    ? "This Session is Done: its transcript can be read, not added to."
    : "Type a turn… (Enter sends, Shift-Enter for a new line)";

  const { mic, settings, hasDeepgramKey } = voice;
  micState.textContent = screen.session.readOnly
    ? "Mic off: this Session is Done"
    : !capturing
      ? (micError ?? "Mic off")
      : !hasDeepgramKey
        ? "No Deepgram key"
        : mic.muted
          ? "Mic muted"
          : mic.live
            ? "Listening"
            : "Hold to talk";
  micState.classList.toggle("live", capturing && hasDeepgramKey && mic.live);
  micStart.hidden = capturing;
  controlsStatus.textContent = voice.status;
  // Each toggle's label names what a click will do; its fill and `aria-pressed`, whether it is on.
  pauseButton.disabled = screen.session.readOnly;
  pauseButton.setAttribute("aria-pressed", String(voice.speech.paused));
  byId("pause").querySelector(".label")!.textContent = voice.speech.paused ? "Play" : "Pause";
  micMute.setAttribute("aria-pressed", String(mic.muted));
  micMute.textContent = mic.muted ? "Unmute mic" : "Mute";
  holdMode.setAttribute("aria-pressed", String(mic.mode === "hold-to-talk"));
  talkButton.hidden = mic.mode !== "hold-to-talk";
  talkButton.setAttribute("aria-pressed", String(mic.holding));
  // Hush and Skip are disabled when they would do nothing.
  hushButton.disabled = !voice.speech.speaking;
  skipButton.disabled = screen.session.readOnly || !voice.speech.working;
  voiceMute.setAttribute("aria-pressed", String(voice.speech.muted));
  voiceMute.textContent = voice.speech.muted ? "Unmute voice" : "Mute voice";
  // Pointing: pick mode, and the chip that goes with the next turn.
  const { picking, chip: picked } = screen.interview.pointing;
  pickButton.disabled = screen.session.readOnly;
  pickButton.setAttribute("aria-pressed", String(picking));
  pickButton.textContent = picking ? "Picking… (click to stop)" : "Pick";
  sessionScreen.classList.toggle("picking", picking);
  chip.hidden = picked === null;
  byId("chip-label").textContent = picked ? pickLabel(picked) : "";
  showKey(keyForm, keyLabel, "Deepgram key", voice.keys.deepgram);
  showKey(azureForm, azureLabel, "Azure Speech key", voice.keys.azureSpeech);
  const editing = document.activeElement;
  if (editing !== holdBox) holdBox.value = String(settings.holdMs / 1000);
  if (editing !== thresholdBox) thresholdBox.value = String(settings.eotThreshold);
  if (editing !== keytermsBox) keytermsBox.value = settings.keyterms.join(", ");

  notice.hidden = screen.interview.notice === null;
  notice.textContent = screen.interview.notice ?? "";

  const { asked, queued } = screen.work.questions;
  byId("asked").replaceChildren(...asked.map(questionItem));
  byId("queued").replaceChildren(...queued.map(questionItem));
  byId("asked-head").hidden = asked.length === 0;
  byId("queued-head").hidden = queued.length === 0;
  byId("questions-empty").hidden = asked.length + queued.length > 0;
  byId("question-count").textContent = queued.length > 0 ? String(queued.length) : "";
  const { decisions, activity } = screen.work;
  byId("decisions-empty").hidden = decisions.length > 0;
  byId("decision-list").replaceChildren(
    ...decisions.map((decision) => {
      const item = document.createElement("li");
      item.textContent = decision.text;
      return item;
    }),
  );
  byId("job-list").replaceChildren(...activity.map(jobItem));

  // The Spec and its Tickets are read-only here: they change only by talking.
  const { spec, tickets, confirms } = screen.work;
  byId("spec-empty").hidden = spec !== null;
  byId("spec-title").hidden = spec === null;
  byId("spec-title").textContent = spec ? `#${spec.number} ${spec.title}` : "";
  // In pick mode a click on a section or a Ticket picks it.
  byId("spec-body").replaceChildren(
    ...screen.work.specSections.map((section, index) => {
      const block = document.createElement("section");
      block.className = "spec-section";
      const head = document.createElement("h3");
      head.textContent = section.heading;
      const text = document.createElement("p");
      text.textContent = section.text;
      block.append(head, text);
      block.addEventListener("click", () => {
        if (current?.screen.kind === "session" && current.screen.interview.pointing.picking)
          send({ type: "pick", target: { kind: "spec-section", index, heading: section.heading } });
      });
      return block;
    }),
  );
  byId("tickets-head").hidden = tickets.length === 0;
  byId("ticket-list").replaceChildren(
    ...tickets.map((ticket) => {
      const item = document.createElement("li");
      item.textContent = `#${ticket.number} ${ticket.title}`;
      item.addEventListener("click", () => {
        if (current?.screen.kind === "session" && current.screen.interview.pointing.picking)
          send({ type: "pick", target: { kind: "ticket", number: ticket.number } });
      });
      if (ticket.held !== null) {
        const held = document.createElement("span");
        held.className = "ticket-held";
        held.textContent = ` held while the prototype for "${ticket.held}" runs`;
        item.append(held);
      }
      return item;
    }),
  );
  byId("send-offs").replaceChildren(...confirms.map(confirmItem));

  // The Build tab is read-only: GitHub says where each Ticket stands.
  const { build, devUrl } = screen.work;
  const dev = byId("build-dev");
  dev.hidden = devUrl === null;
  dev.replaceChildren(...(devUrl === null ? [] : ["Dev: ", browserLink(devUrl, devUrl)]));
  byId("build-empty").hidden = build.length > 0;
  byId("build-list").replaceChildren(...build.map(buildItem));
}

/** One released Ticket as the Build tab shows it: its issue, where it stands, its pull request. */
function buildItem(row: BuildRow): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "build-row";
  item.dataset.state = row.state;
  const ticket = browserLink(row.url, `#${row.number} ${row.title}`);
  ticket.classList.add("build-ticket");
  const state = document.createElement("span");
  state.className = "build-state";
  state.textContent = row.state;
  item.append(ticket, state);
  if (row.pullUrl) item.append(browserLink(row.pullUrl, "pull request"));
  return item;
}

/** A link the main process opens in the owner's browser; plain text when there is nowhere to go. */
function browserLink(url: string | null, text: string): HTMLElement {
  if (url === null) {
    const plain = document.createElement("span");
    plain.textContent = text;
    return plain;
  }
  const link = document.createElement("a");
  link.href = url;
  // A new window, which the main process turns into the owner's browser.
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = text;
  return link;
}

/** Something a Job wants to send to GitHub: filed only when the owner clicks, never by voice. */
function confirmItem(confirm: ConfirmView): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "send-off";
  const head = document.createElement("p");
  head.className = "send-off-head";
  head.textContent =
    confirm.kind === "spec"
      ? `Create the Spec issue on GitHub: ${confirm.title}`
      : confirm.prototype !== null
        ? `File this Ticket under the Spec and hold it, without ready-for-agent, while the prototype for "${confirm.prototype}" runs: ${confirm.title}`
        : `File this Ticket under the Spec and release it to the agent runner (ready-for-agent): ${confirm.title}`;
  const body = document.createElement("pre");
  body.className = "send-off-body";
  body.textContent = confirm.body;
  const yes = document.createElement("button");
  yes.type = "button";
  yes.textContent =
    confirm.kind === "spec"
      ? "Create Spec"
      : confirm.prototype !== null
        ? "File and hold"
        : "File and release";
  yes.addEventListener("click", () => send({ type: "confirm", id: confirm.id }));
  const no = document.createElement("button");
  no.type = "button";
  no.textContent = "Not now";
  no.addEventListener("click", () => send({ type: "decline", id: confirm.id }));
  item.append(head, body, yes, no);
  return item;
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

// ---- the mic: 16 kHz mono, echo-cancelled, 80 ms linear16 frames from the worklet ----

async function startMic(): Promise<void> {
  if (capturing) return;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    context = new AudioContext({ sampleRate: 16_000 });
    await context.audioWorklet.addModule("mic-worklet.js");
    const frames = new AudioWorkletNode(context, "mic-frames");
    frames.port.onmessage = (event: MessageEvent<ArrayBuffer>) => send({ type: "audio", frame: event.data });
    context.createMediaStreamSource(stream).connect(frames);
    await context.resume();
    capturing = true;
    micError = undefined;
  } catch (error) {
    // A half-started mic is let go, so "Start mic" does not leave one open per try.
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close();
    micError = `Mic unavailable: ${(error as Error).message}`;
    micState.textContent = micError;
  }
  if (current) render(current);
}

micStart.addEventListener("click", () => void startMic());
micMute.addEventListener("click", () => send({ type: "mic", change: { muted: !current?.voice.mic.muted } }));
holdMode.addEventListener("click", () =>
  send({
    type: "mic",
    change: { mode: current?.voice.mic.mode === "hold-to-talk" ? "open" : "hold-to-talk", holding: false },
  }),
);
const togglePause = () => send({ type: "pause", paused: !current?.voice.speech.paused });
pauseButton.addEventListener("click", togglePause);
/** Hush and Skip flash when used, by click or key. */
const flash = (button: HTMLButtonElement) => {
  button.classList.remove("flash");
  void button.offsetWidth;
  button.classList.add("flash");
};

const holding = (on: boolean) => {
  if (current?.voice.mic.holding !== on) send({ type: "mic", change: { holding: on } });
};
talkButton.addEventListener("pointerdown", () => holding(true));
talkButton.addEventListener("pointerup", () => holding(false));
talkButton.addEventListener("pointerleave", () => holding(false));
const inTextField = (target: EventTarget | null) =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
hushButton.addEventListener("click", () => {
  flash(hushButton);
  send({ type: "hush" });
});
skipButton.addEventListener("click", () => {
  flash(skipButton);
  send({ type: "stop-turn" });
});
voiceMute.addEventListener("click", () => send({ type: "voice-mute", muted: !current?.voice.speech.muted }));
pickButton.addEventListener("click", () => {
  const screen = current?.screen;
  if (screen?.kind === "session") send({ type: "set-picking", on: !screen.interview.pointing.picking });
});
byId<HTMLButtonElement>("chip-drop").addEventListener("click", () => send({ type: "drop-chip" }));
/** The button a pointer last pressed: it keeps the focus, but Space is still Pause there. */
let clickedButton: HTMLButtonElement | null = null;
window.addEventListener(
  "pointerdown",
  (event) => {
    clickedButton = event.target instanceof Element ? event.target.closest("button") : null;
  },
  true,
);
window.addEventListener("keydown", (event) => {
  // Esc hushes the agent and Shift-Esc skips its turn, wherever the focus is; with Voice
  // settings open, Esc closes them instead (the dialog's own cancel).
  if (event.key === "Escape" && !event.shiftKey && voiceSettings.open) return;
  if (event.key === "Escape" && current?.screen.kind === "session") {
    const button = event.shiftKey ? skipButton : hushButton;
    if (!button.disabled) flash(button);
    send({ type: event.shiftKey ? "stop-turn" : "hush" });
    return;
  }
  if (event.key === "Tab") clickedButton = null;
  // Space pauses and plays outside a text field; in one it types a space. A button the keyboard
  // focused (Tab) keeps Space to click it; one a click left focused does not, so Space after
  // clicking Mute voice or a tab still pauses (preventing the keydown stops that button's click).
  if (
    event.key === " " &&
    current?.screen.kind === "session" &&
    !current.screen.session.readOnly &&
    !voiceSettings.open &&
    !inTextField(event.target) &&
    !(event.target instanceof HTMLButtonElement && event.target !== clickedButton)
  ) {
    event.preventDefault();
    if (!event.repeat) togglePause();
    return;
  }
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

// Voice settings pop out over the foot of the Interview pane; Esc or × closes them.
byId<HTMLButtonElement>("voice-settings-open").addEventListener("click", () => voiceSettings.showModal());
byId<HTMLButtonElement>("voice-settings-close").addEventListener("click", () => voiceSettings.close());

/**
 * A key's form: where the key comes from, and read-only when a higher place sets it. A missing
 * key's note is a whole sentence that names the key, so it stands as the label on its own.
 */
function showKey(form: HTMLFormElement, label: HTMLLabelElement, name: string, key: KeyStatus): void {
  label.textContent = key.source === undefined ? key.note : `${name} (${key.note})`;
  for (const field of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button"))
    field.disabled = !key.editable;
}

keyForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (keyBox.value.trim() === "") return;
  send({ type: "deepgram-key", key: keyBox.value });
  keyBox.value = "";
});
azureForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (azureKeyBox.value.trim() === "" || azureRegionBox.value.trim() === "") return;
  send({ type: "azure-key", key: azureKeyBox.value, region: azureRegionBox.value });
  azureKeyBox.value = "";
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

/** A chip's words: what was picked, short enough for one line. */
function pickLabel(picked: Picked): string {
  switch (picked.kind) {
    case "spec-section":
      return `Spec: ${picked.heading}`;
    case "ticket":
      return `Ticket #${picked.number}: ${picked.title}`;
    case "prototype": {
      const tag = /^<([\w-]+)/.exec(picked.html)?.[1] ?? "element";
      return `<${tag}> ${picked.loc ?? picked.selector}`;
    }
  }
}

// ---- typed turns ----

function sendTurn(): void {
  const text = textBox.value;
  if (!engine || text.trim() === "") return;
  send({ type: "typed-turn", text });
  textBox.value = "";
}

byId<HTMLButtonElement>("adopt-repo").addEventListener("click", () => send({ type: "adopt-repo" }));
byId<HTMLButtonElement>("adopt-go").addEventListener("click", () => send({ type: "confirm-adopt" }));
byId<HTMLButtonElement>("adopt-open").addEventListener("click", () =>
  send({ type: "pick-project", path: adoptPath }),
);
byId<HTMLButtonElement>("new-project").addEventListener("click", () => send({ type: "new-project" }));
newProjectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  send({ type: "name-new-project", name: newProjectName.value, whatItIs: newProjectWhat.value });
});
createButton.addEventListener("click", () => send({ type: "create-new-project" }));
changeNameButton.addEventListener("click", () => send({ type: "new-project" }));
byId<HTMLButtonElement>("new-session").addEventListener("click", () => send({ type: "new-session" }));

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
