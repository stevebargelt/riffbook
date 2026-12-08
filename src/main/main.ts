// The main process: owns windows, and joins each renderer to the agent host with a
// MessagePort. It never sees the Session itself.

import { app, BrowserWindow, MessageChannelMain, utilityProcess, type UtilityProcess } from "electron";
import * as path from "node:path";
import { ENGINE_PORT, RENDERER_PORT, USER_DATA_ARG } from "../shared/ports";
import { sessionWindowOptions } from "./window-options";

let agentHost: UtilityProcess | undefined;

function startAgentHost(): UtilityProcess {
  const host = utilityProcess.fork(
    path.join(__dirname, "agent-host.js"),
    [USER_DATA_ARG, app.getPath("userData")],
    {
      serviceName: "Riffbook agent host",
    },
  );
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
