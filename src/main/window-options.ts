import type { BrowserWindowConstructorOptions } from "electron";

/** The Session window: the renderer gets no Node, only the port its preload forwards. */
export function sessionWindowOptions(preloadPath: string): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 500,
    title: "Riffbook",
    backgroundColor: "#16161a",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  };
}
