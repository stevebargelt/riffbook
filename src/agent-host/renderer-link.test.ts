import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import discovery from "../playbooks/discovery.json";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine } from "../engine/session-engine";
import { createFakeAdapters } from "../engine/fakes";
import { linkRenderer, type HostMessage } from "./renderer-link";

const emptyViewModel = {
  interview: { entries: [], notice: null },
  work: { questions: { asked: [], queued: [] }, activity: [], decisions: [], interviewer: null },
};

// A real MessageChannel stands in for Electron's: the link only needs send and receive.
const open: MessagePort[] = [];
afterEach(() => {
  for (const port of open.splice(0)) port.close();
});

function setUp() {
  const { port1: hostSide, port2: rendererSide } = new MessageChannel();
  open.push(hostSide, rendererSide);
  const engine = createSessionEngine(createFakeAdapters({ startAt: 0 }).adapters, parsePlaybook(discovery));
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

  return { engine, rendererSide, received, nextMessages };
}

describe("agent host ↔ renderer link", () => {
  it("sends the renderer the current view model as soon as it links", async () => {
    const { nextMessages } = setUp();

    const [first] = await nextMessages(1);

    expect(first).toEqual({ type: "view-model", viewModel: emptyViewModel });
  });

  it("routes a turn typed in the renderer through the Session engine and back as a view model", async () => {
    const { engine, rendererSide, nextMessages } = setUp();
    await nextMessages(1);

    rendererSide.postMessage({ type: "typed-turn", text: "Let's talk about sync" });
    const [, second] = await nextMessages(2);

    expect(second).toEqual({ type: "view-model", viewModel: engine.viewModel() });
    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual(["Let's talk about sync"]);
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
    const engine = createSessionEngine(createFakeAdapters({ startAt: 0 }).adapters, parsePlaybook(discovery));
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

    expect(engine.viewModel().interview.entries.map((e) => e.text)).toEqual(["real"]);
  });
});
