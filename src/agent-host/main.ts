// The agent host: an Electron utilityProcess that owns the Session engine.
// The main process hands it one end of a MessagePort for each renderer load, and shows the
// build's notices it sends.

import type { MessagePortMain } from "electron";
import { parsePlaybook } from "../engine/playbook";
import { createSessionEngine } from "../engine/session-engine";
import discovery from "../playbooks/discovery.json";
import { BUILD_NOTICE, RENDERER_PORT } from "../shared/ports";
import { followBuild } from "./follow-build";
import { linkRenderer } from "./renderer-link";
import { realWorld } from "./world";

const { adapters, speechPlayer, log } = realWorld();
const engine = createSessionEngine(adapters, parsePlaybook(discovery));

// GitHub is read here; the main process shows each notice as a macOS notification.
followBuild({
  engine,
  clock: adapters.clock,
  notify: (notice) => process.parentPort.postMessage({ type: BUILD_NOTICE, ...notice }),
  log,
});

process.parentPort.on("message", (event: { data: unknown; ports: MessagePortMain[] }) => {
  const [port] = event.ports;
  if (!port || (event.data as { type?: unknown } | null)?.type !== RENDERER_PORT) return;
  const unlink = linkRenderer(engine, speechPlayer, {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => port.on("message", (messageEvent) => handler(messageEvent.data)),
  });
  port.on("close", unlink);
  port.start();
});
