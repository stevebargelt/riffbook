// The main process: owns windows and dialogs, and joins each renderer to the agent host with
// a MessagePort. It never sees the Session itself. It tells the agent host where Riffbook's
// app data lives (Electron's userData folder, which also holds the owner's keys), and shows the
// "Adopt repo…" folder dialog for it.

import {
  app,
  BrowserWindow,
  dialog,
  MessageChannelMain,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import * as path from "node:path";
import { APP_DATA_ENV, CHOOSE_FOLDER, ENGINE_PORT, FOLDER_CHOSEN, RENDERER_PORT } from "../shared/ports";
import { sessionWindowOptions } from "./window-options";

let agentHost: UtilityProcess | undefined;

function startAgentHost(): UtilityProcess {
  const host = utilityProcess.fork(path.join(__dirname, "agent-host.js"), [], {
    serviceName: "Riffbook agent host",
    env: { ...process.env, [APP_DATA_ENV]: app.getPath("userData") },
  });
  host.on("message", (message: { type?: unknown; id?: unknown } | null) => {
    if (message?.type !== CHOOSE_FOLDER) return;
    const options = { title: "Adopt repo", properties: ["openDirectory" as const] };
    const window = BrowserWindow.getFocusedWindow();
    // Always answer, with no folder when the dialog fails, so the agent host never waits forever.
    void (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options))
      .then(
        (result) => (result.canceled ? undefined : result.filePaths[0]),
        (error: unknown) => {
          console.error("Riffbook could not show the Adopt repo dialog", error);
          return undefined;
        },
      )
      .then((folder) => host.postMessage({ type: FOLDER_CHOSEN, id: message.id, path: folder }));
  });
  host.on("exit", (code) => {
    if (agentHost === host) agentHost = undefined;
    console.error(`Riffbook agent host exited with code ${code}`);
  });
  return host;
}

function openSessionWindow(): void {
  const window = new BrowserWindow(sessionWindowOptions(path.join(__dirname, "preload.js")));

  // A fresh channel on every load, so a reloaded renderer is linked again.
  window.webContents.on("did-finish-load", () => {
    agentHost ??= startAgentHost();
    const { port1, port2 } = new MessageChannelMain();
    agentHost.postMessage({ type: RENDERER_PORT }, [port1]);
    window.webContents.postMessage(ENGINE_PORT, null, [port2]);
  });

  void window.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(() => {
  agentHost = startAgentHost();
  openSessionWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) openSessionWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  agentHost?.kill();
});
