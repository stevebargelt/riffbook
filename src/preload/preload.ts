// Hands the renderer its end of the port to the agent host, and nothing else.
// The page is Riffbook's own local file, whose origin is opaque, so the target is "*".

import { ipcRenderer } from "electron";

ipcRenderer.on("engine-port", (event) => {
  window.postMessage("engine-port", "*", event.ports);
});
