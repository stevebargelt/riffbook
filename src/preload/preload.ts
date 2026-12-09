// Hands the renderer its end of the port to the agent host, and passes the Web view's place on
// to the main process; nothing else. The page is Riffbook's own local file, whose origin is
// opaque, so the target is "*".

import { ipcRenderer } from "electron";
import { ENGINE_PORT, WEB_VIEW } from "../shared/ports";

ipcRenderer.on(ENGINE_PORT, (event) => {
  window.postMessage(ENGINE_PORT, "*", event.ports);
});

window.addEventListener("message", (event: MessageEvent) => {
  const data = event.data as { type?: unknown; url?: unknown; bounds?: unknown; picking?: unknown } | null;
  if (event.source !== window || data?.type !== WEB_VIEW) return;
  ipcRenderer.send(WEB_VIEW, { url: data.url, bounds: data.bounds, picking: data.picking });
});
