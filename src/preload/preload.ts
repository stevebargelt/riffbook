// Hands the renderer its end of the port to the agent host, and nothing else.
// The page is Riffbook's own local file, whose origin is opaque, so the target is "*".

import { ipcRenderer } from "electron";
import { ENGINE_PORT } from "../shared/ports";

ipcRenderer.on(ENGINE_PORT, (event) => {
  window.postMessage(ENGINE_PORT, "*", event.ports);
});
