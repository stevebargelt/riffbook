// The agent host: an Electron utilityProcess that owns the Session engine.
// The main process first sends it the keys saved in Voice settings, then hands it one end of a
// MessagePort for each renderer load, and shows the build's notices it sends.

import type { MessagePortMain } from "electron";
import type { KeyValues } from "../engine/adapters";
import { voiceKeys } from "../engine/keys";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine, type SessionEngine } from "../engine/session-engine";
import discovery from "../playbooks/discovery.json";
import { BUILD_NOTICE, RENDERER_PORT, SAVED_KEYS } from "../shared/ports";
import { followBuild } from "./follow-build";
import { linkRenderer, type SpeechPlayer } from "./renderer-link";
import { realWorld } from "./world";

let started: { engine: SessionEngine; speechPlayer: SpeechPlayer } | undefined;
/** Ports that came before the saved keys, linked once the engine starts. */
const waiting: MessagePortMain[] = [];

function start(saved: KeyValues, canSave: boolean): void {
  const { adapters, speechPlayer, log } = realWorld(saved, canSave);
  const engine = createSessionEngine(adapters, parsePlaybook(discovery));
  started = { engine, speechPlayer };
  // GitHub is read here; the main process shows each notice as a macOS notification.
  followBuild({
    engine,
    clock: adapters.clock,
    notify: (notice) => process.parentPort.postMessage({ type: BUILD_NOTICE, ...notice }),
    log,
  });
  waiting.splice(0).forEach(link);
}

function link(port: MessagePortMain): void {
  const { engine, speechPlayer } = started!;
  const unlink = linkRenderer(engine, speechPlayer, {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => port.on("message", (messageEvent) => handler(messageEvent.data)),
  });
  port.on("close", unlink);
  port.start();
}

process.parentPort.on("message", (event: { data: unknown; ports: MessagePortMain[] }) => {
  const message = event.data as { type?: unknown; keys?: unknown; canSave?: unknown } | null;
  if (message?.type === SAVED_KEYS && !started) {
    const keys = typeof message.keys === "object" && message.keys !== null ? message.keys : {};
    return start(voiceKeys(keys as Record<string, string | undefined>), message.canSave === true);
  }
  const [port] = event.ports;
  if (!port || message?.type !== RENDERER_PORT) return;
  if (started) link(port);
  else waiting.push(port);
});
