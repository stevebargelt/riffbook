import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine, type SessionEngine } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import { linkRenderer, type HostMessage } from "./renderer-link";

/** A just-started Session, as the open Session's screen shows it. */
const emptySession = {
  kind: "session",
  interview: { entries: [], notice: null },
  work: { questions: { asked: [], queued: [] }, activity: [], decisions: [], interviewer: null },
};

// A real MessageChannel stands in for Electron's: the link only needs send and receive.
const open: MessagePort[] = [];
afterEach(() => {
  for (const port of open.splice(0)) port.close();
});

const RECIPES = "/Users/owner/code/recipes";

/** An engine with one repo under ~/code, a Session already open in it. */
function openEngine() {
  const fakes = createFakeAdapters({ startAt: 0 });
  fakes.projects.repos = [RECIPES];
  const engine = createSessionEngine(fakes.adapters, parsePlaybook(discovery));
  engine.pickProject(RECIPES);
  engine.newSession();
  return { engine, fakes };
}

const texts = (engine: SessionEngine) => {
  const screen = engine.viewModel().screen;
  return screen.kind === "session" ? screen.interview.entries.map((e) => e.text) : [];
};

function setUp() {
  const { port1: hostSide, port2: rendererSide } = new MessageChannel();
  open.push(hostSide, rendererSide);
  const { engine, fakes } = openEngine();
  linkRenderer(engine, {
    send: (message) => hostSide.postMessage(message),
    onMessage: (handler) => hostSide.on("message", handler),
  });

  const received: HostMessage[] = [];
  const waiters: Array<() => void> = [];
  rendererSide.on("message", (message: HostMessage) => {
    received.push(message);
    waiters.splice(0).forEach((wake) => wake());
  });
  const nextMessages = (count: number) =>
    new Promise<HostMessage[]>((resolve) => {
      const check = () =>
        received.length >= count ? resolve(received.slice(0, count)) : waiters.push(check);
      check();
    });

  return { engine, fakes, rendererSide, received, nextMessages };
}

describe("agent host ↔ renderer link", () => {
  it("sends the renderer the current view model as soon as it links", async () => {
    const { engine, nextMessages } = setUp();

    const [first] = await nextMessages(1);

    expect(first).toEqual({ type: "view-model", viewModel: engine.viewModel() });
    expect(engine.viewModel().screen).toMatchObject(emptySession);
  });

  it("routes a turn typed in the renderer through the Session engine and back as a view model", async () => {
    const { engine, rendererSide, nextMessages } = setUp();
    await nextMessages(1);

    rendererSide.postMessage({ type: "typed-turn", text: "Let's talk about sync" });
    const [, second] = await nextMessages(2);

    expect(second).toEqual({ type: "view-model", viewModel: engine.viewModel() });
    expect(texts(engine)).toEqual(["Let's talk about sync"]);
  });

  it("sends the renderer nothing but view models", async () => {
    const { rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "typed-turn", text: "one" });
    rendererSide.postMessage({ type: "typed-turn", text: "two" });
    const messages = await nextMessages(3);

    for (const message of messages) {
      expect(Object.keys(message).sort()).toEqual(["type", "viewModel"]);
      expect(message.type).toBe("view-model");
    }
  });

  it("stops sending view models once unlinked, as when a reloaded window's old port closes", () => {
    const { engine } = openEngine();
    const sent: HostMessage[] = [];
    const unlink = linkRenderer(engine, { send: (m) => sent.push(m), onMessage: () => {} });

    unlink();
    engine.typedTurn("after the reload");

    expect(sent).toHaveLength(1);
  });

  it("ignores messages that are not typed turns", async () => {
    const { engine, rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "something-else", text: "sneaky" });
    rendererSide.postMessage({ type: "typed-turn", text: 42 });
    rendererSide.postMessage("typed-turn");
    rendererSide.postMessage({ type: "typed-turn", text: "real" });
    await nextMessages(2);

    expect(texts(engine)).toEqual(["real"]);
  });

  it("routes the owner's moves between screens: picker, Project home, Session and back", async () => {
    const { engine, rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "pick-project", path: RECIPES });
    rendererSide.postMessage({ type: "new-session" });
    rendererSide.postMessage({ type: "show-project" });
    rendererSide.postMessage({ type: "open-session", id: "1" });
    const messages = await nextMessages(6);

    expect(messages.slice(1).map((m) => m.viewModel.screen.kind)).toEqual([
      "projects",
      "project",
      "session",
      "project",
      "session",
    ]);
    const screen = engine.viewModel().screen;
    expect(screen.kind === "session" && screen.session.id).toBe("1");
  });

  it('asks for a folder when the renderer sends "add-folder", and opens its home', async () => {
    const { fakes, rendererSide, nextMessages } = setUp();
    fakes.projects.folders = ["/Volumes/work/side"];
    fakes.projects.choices = ["/Volumes/work/side"];

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "add-folder" });
    const [, , third] = await nextMessages(3);

    expect(third!.viewModel.screen).toMatchObject({
      kind: "project",
      project: { path: "/Volumes/work/side" },
    });
  });

  it('routes "New project…": the name, then the on-screen confirm, then the new Project\'s home', async () => {
    const { fakes, rendererSide, nextMessages } = setUp();

    rendererSide.postMessage({ type: "show-projects" });
    rendererSide.postMessage({ type: "new-project" });
    rendererSide.postMessage({ type: "name-new-project", name: 42, whatItIs: "A plant log" });
    rendererSide.postMessage({ type: "name-new-project", name: "plants" });
    rendererSide.postMessage({ type: "name-new-project", name: "plants", whatItIs: "A plant log" });
    rendererSide.postMessage({ type: "create-new-project" });
    const messages = await nextMessages(6);

    expect(messages.slice(1).map((m) => m.viewModel.screen)).toEqual([
      expect.objectContaining({ kind: "projects" }),
      expect.objectContaining({ kind: "new-project", confirm: null }),
      expect.objectContaining({
        kind: "new-project",
        confirm: { path: "/Users/owner/code/plants", whatItIs: "A plant log" },
      }),
      expect.objectContaining({ kind: "new-project", creating: true }),
      expect.objectContaining({
        kind: "project",
        project: { name: "plants", path: "/Users/owner/code/plants" },
      }),
    ]);
    expect(fakes.projects.created).toEqual([{ name: "plants", whatItIs: "A plant log" }]);
  });
});
