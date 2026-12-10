// The main process: owns windows and dialogs, and joins each renderer to the agent host with
// a MessagePort. It never sees the Session itself. It tells the agent host where Riffbook's
// app data lives (Electron's userData folder, which also holds the owner's saved keys, which it
// alone can decrypt and hands the agent host over its port), shows the
// "Adopt repo…" folder dialog for it, runs the prototypes' dev servers it asks for, each sandboxed,
// shows the build's notices as macOS notifications, and opens the Build tab's links (GitHub's, and
// the Projects' dev URLs the agent host names) in the browser. It lays each running prototype
// over the Web view's pane, in a sandboxed WebContentsView (`web-view.ts`).

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  Notification,
  safeStorage,
  session,
  shell,
  utilityProcess,
  WebContentsView,
  type Rectangle,
  type UtilityProcess,
  type WebContents,
} from "electron";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import type { KeyValues } from "../engine/adapters";
import { outsideAsar } from "../shared/asar";
import {
  APP_DATA_ENV,
  BUILD_NOTICE,
  CHOOSE_FOLDER,
  DEV_URLS,
  ENGINE_PORT,
  FOLDER_CHOSEN,
  PROTOTYPE_ERROR,
  PROTOTYPE_PICK,
  PROTOTYPE_READY,
  PROTOTYPE_SCREENSHOT,
  PROTOTYPE_SCREENSHOT_TAKEN,
  PROTOTYPE_START,
  PROTOTYPE_STOP,
  RENDERER_PORT,
  SAVE_KEYS,
  SAVED_KEYS,
  WEB_VIEW,
} from "../shared/ports";
import { startPrototypeServer } from "./prototype-server";
import { sandboxWorld } from "./sandbox";
import { savedKeys } from "./saved-keys";
import { PROTOTYPE_PARTITION, webView, webViewOptions, type WebView } from "./web-view";
import { opensInBrowser, sessionWindowOptions } from "./window-options";

let agentHost: UtilityProcess | undefined;

/** A message from the agent host, any of whose fields may be missing. */
type FromHost =
  | { [field in "type" | "id" | "shot" | "folder" | "PATH" | "title" | "body" | "keys" | "urls"]?: unknown }
  | null;

/** The Projects' dev URLs, as the agent host last named them: the Build tab may open these. */
let devUrls: ReadonlySet<string> = new Set();

/** The prototypes' dev servers the main process runs, by the agent host's id for each. */
const prototypeServers = new Map<unknown, { stop(): void }>();

/** Where each of those dev servers answers, once it does: the only pages the Web view shows. */
const prototypeUrls = new Map<unknown, string>();

/** Each Session window's Web view, by the window's page. */
const webViews = new Map<WebContents, WebView>();

function stopPrototypeServer(id: unknown): void {
  prototypeServers.get(id)?.stop();
  prototypeServers.delete(id);
  const url = prototypeUrls.get(id);
  prototypeUrls.delete(id);
  if (url !== undefined) for (const web of webViews.values()) web.drop(url);
}

function stopPrototypeServers(): void {
  for (const id of [...prototypeServers.keys()]) stopPrototypeServer(id);
}

/** Shows the prototype the renderer's Web view asks for over its pane, or hides it. */
function placeWebView(sender: WebContents, message: unknown): void {
  const web = webViews.get(sender);
  if (!web) return;
  const { url, bounds, picking } = (message ?? {}) as { url?: unknown; bounds?: unknown; picking?: unknown };
  const known = typeof url === "string" && [...prototypeUrls.values()].includes(url);
  if (known && isBounds(bounds)) web.show(url, bounds, picking === true);
  else web.hide();
}

function isBounds(value: unknown): value is Rectangle {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n));
}

/** Answers the agent host with a screenshot of the prototype `id` as a Session window's Web view shows it. */
function screenshotPrototype(host: UtilityProcess, id: unknown, shot: unknown): void {
  const url = prototypeUrls.get(id);
  const taking =
    url === undefined ? undefined : [...webViews.values()].map((web) => web.capture(url)).find(Boolean);
  const answer = (said: { png: string } | { error: string }) =>
    host.postMessage({ type: PROTOTYPE_SCREENSHOT_TAKEN, id, shot, ...said });
  if (!taking) return answer({ error: "the Web view is not showing this prototype now" });
  taking.then(
    (png) => answer({ png }),
    (error: unknown) => answer({ error: error instanceof Error ? error.message : String(error) }),
  );
}

/** Starts the dev server the agent host asks for, and tells it when it answers and what goes wrong. */
function startPrototype(host: UtilityProcess, id: unknown, folder: string, PATH: string): void {
  stopPrototypeServer(id);
  let world;
  try {
    // Run from outside app.asar: srt hands files it finds beside itself to other programs.
    const srt = outsideAsar(createRequire(__filename).resolve("@anthropic-ai/sandbox-runtime/dist/cli.js"));
    world = sandboxWorld({ srt, temp: tmpdir() });
  } catch (error) {
    host.postMessage({
      type: PROTOTYPE_ERROR,
      id,
      message: `Riffbook cannot find its sandbox: ${String(error)}`,
    });
    return;
  }
  const server = startPrototypeServer(
    world,
    { folder, PATH, HOME: process.env.HOME || homedir(), appData: app.getPath("userData") },
    {
      ready: (url) => {
        prototypeUrls.set(id, url);
        host.postMessage({ type: PROTOTYPE_READY, id, url });
      },
      error: (message) => host.postMessage({ type: PROTOTYPE_ERROR, id, message }),
      pick: (element) => host.postMessage({ type: PROTOTYPE_PICK, id, element }),
    },
  );
  prototypeServers.set(id, server);
}

function startAgentHost(): UtilityProcess {
  const host = utilityProcess.fork(path.join(__dirname, "agent-host.js"), [], {
    serviceName: "Riffbook agent host",
    env: { ...process.env, [APP_DATA_ENV]: app.getPath("userData") },
  });
  const keys = savedKeys(app.getPath("userData"), safeStorage);
  let saved: KeyValues = {};
  try {
    saved = keys.read();
  } catch (error) {
    console.error("Riffbook could not read its saved keys", error);
  }
  // First, before anything else: the agent host waits for it.
  host.postMessage({ type: SAVED_KEYS, keys: saved, canSave: keys.canSave() });
  host.on("message", (message: FromHost) => {
    if (message?.type === SAVE_KEYS && typeof message.keys === "object" && message.keys !== null) {
      try {
        saved = keys.save(message.keys as Record<string, string>);
      } catch (error) {
        console.error("Riffbook could not save the keys", error);
      }
      // Always answer with what is saved, so a save that failed does not show as saved.
      host.postMessage({ type: SAVED_KEYS, keys: saved, canSave: keys.canSave() });
      return;
    }
    if (message?.type === BUILD_NOTICE && typeof message.title === "string") {
      const body = typeof message.body === "string" ? message.body : "";
      if (Notification.isSupported()) new Notification({ title: message.title, body }).show();
      return;
    }
    if (message?.type === DEV_URLS && Array.isArray(message.urls)) {
      devUrls = new Set(message.urls.filter((url): url is string => typeof url === "string"));
      return;
    }
    if (message?.type === PROTOTYPE_START && typeof message.folder === "string") {
      startPrototype(host, message.id, message.folder, typeof message.PATH === "string" ? message.PATH : "");
      return;
    }
    if (message?.type === PROTOTYPE_SCREENSHOT) {
      screenshotPrototype(host, message.id, message.shot);
      return;
    }
    if (message?.type === PROTOTYPE_STOP) {
      stopPrototypeServer(message.id);
      return;
    }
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
    // Its prototypes went with it.
    stopPrototypeServers();
    // The next agent host names the dev URLs afresh, and names none when there are none.
    devUrls = new Set();
    if (agentHost === host) agentHost = undefined;
    console.error(`Riffbook agent host exited with code ${code}`);
  });
  return host;
}

function openSessionWindow(): void {
  const window = new BrowserWindow(sessionWindowOptions(path.join(__dirname, "preload.js")));
  const page = window.webContents;
  const web = webView(window, () => new WebContentsView(webViewOptions()));
  webViews.set(page, web);
  // Electron leaves a child view's page running when its window closes: close it while the
  // window is still there to take it off (a close called off leaves the page to load again).
  window.on("close", () => web.close());
  window.on("closed", () => webViews.delete(page));
  // No page opens a window of Riffbook's: a GitHub link or a Project's dev URL opens in the
  // owner's browser, anything else nowhere.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (opensInBrowser(url, devUrls)) void shell.openExternal(url);
    return { action: "deny" };
  });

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
  // A prototype asks for nothing: no camera, mic, notifications or anything else.
  const prototypes = session.fromPartition(PROTOTYPE_PARTITION);
  prototypes.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  prototypes.setPermissionCheckHandler(() => false);
  ipcMain.on(WEB_VIEW, (event, message: unknown) => placeWebView(event.sender, message));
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
  stopPrototypeServers();
  agentHost?.kill();
});
