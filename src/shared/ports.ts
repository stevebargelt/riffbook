// The names the processes use to hand the renderer's MessagePort along. The main process
// sends the agent host `{ type: RENDERER_PORT }` with one end, and sends the preload the
// other end on the IPC channel ENGINE_PORT, which the preload posts on to the page under
// the same name. One spelling here, so no process can listen for a name another never sends.

/** What the main process posts to the agent host with the agent host's end of the port. */
export const RENDERER_PORT = "renderer-port";

/** The IPC channel, then the window message, that carries the renderer's end of the port. */
export const ENGINE_PORT = "engine-port";

// "Adopt repo…": the agent host asks the main process, which owns windows and dialogs, to show
// the folder dialog, and the main process answers with the folder chosen.

/** Agent host to main process: `{ type: CHOOSE_FOLDER, id }`, asking for a folder. */
export const CHOOSE_FOLDER = "choose-folder";

/** Main process to agent host: `{ type: FOLDER_CHOSEN, id, path }`; no `path` if cancelled. */
export const FOLDER_CHOSEN = "folder-chosen";

/** The environment variable that tells the agent host where Riffbook's app data lives. */
export const APP_DATA_ENV = "RIFFBOOK_APP_DATA";

// A prototype's dev server: the agent host asks the main process, which owns the prototype
// runners, to start one in a prototype's folder and to stop it; the main process says when it
// answers and passes on its errors. `id` is the agent host's, one per prototype.

/** Agent host to main process: `{ type: PROTOTYPE_START, id, folder, PATH }`, PATH being the owner's login shell's. */
export const PROTOTYPE_START = "prototype-start";

/** Agent host to main process: `{ type: PROTOTYPE_STOP, id }`. */
export const PROTOTYPE_STOP = "prototype-stop";

/** Main process to agent host: `{ type: PROTOTYPE_READY, id, url }`, where its dev server answers. */
export const PROTOTYPE_READY = "prototype-ready";

/** Main process to agent host: `{ type: PROTOTYPE_ERROR, id, message }`, for the prototype's Job. */
export const PROTOTYPE_ERROR = "prototype-error";

/**
 * Main process to agent host: `{ type: PROTOTYPE_PICK, id, element }`, an element the owner picked
 * in the prototype's page in pick mode (a `PickedElement`, already checked by the main process).
 */
export const PROTOTYPE_PICK = "prototype-pick";

/**
 * Agent host to main process: `{ type: PROTOTYPE_SCREENSHOT, id, shot }`, asking for a screenshot
 * of the prototype as the Web view shows it; `shot` is the agent host's, one per screenshot.
 */
export const PROTOTYPE_SCREENSHOT = "prototype-screenshot";

/**
 * Main process to agent host: `{ type: PROTOTYPE_SCREENSHOT_TAKEN, id, shot, png }`, `png` a
 * base64 PNG, or `{ …, error }` saying why there is none.
 */
export const PROTOTYPE_SCREENSHOT_TAKEN = "prototype-screenshot-taken";

// The keys saved in Voice settings: only the main process can encrypt them (Electron's
// `safeStorage`), so it reads them for the agent host and saves what the owner enters there.
// They go over the parent port, never into an environment.

/**
 * Main process to agent host, first of all: `{ type: SAVED_KEYS, keys, canSave }`, `canSave`
 * false when nothing can encrypt a key here. The agent host waits for it. Sent again in answer to
 * each `SAVE_KEYS`, with every key then saved: a save that failed leaves them as they were.
 */
export const SAVED_KEYS = "saved-keys";

/** Agent host to main process: `{ type: SAVE_KEYS, keys }`, keys entered in Voice settings. */
export const SAVE_KEYS = "save-keys";

// Following the build: the agent host checks GitHub and the main process, which owns the Mac's
// notifications, shows what it finds.

/** Agent host to main process: `{ type: BUILD_NOTICE, title, body }`, one macOS notification. */
export const BUILD_NOTICE = "build-notice";

// The Projects' dev URLs: the agent host reads them from home's `AGENTS.md`, and the main
// process, which opens the Build tab's links in the owner's browser, opens those and GitHub's only.

/** Agent host to main process: `{ type: DEV_URLS, urls }`, every dev URL home's `AGENTS.md` names now. */
export const DEV_URLS = "dev-urls";

// The Web view: the renderer draws its pane, and the main process, which owns the window's
// views, lays the prototype's page over it. The page posts the preload a window message
// `{ type: WEB_VIEW, url, bounds }`, which the preload sends on to the main process on the
// IPC channel of the same name. `url` is the prototype to show, or null to hide the Web view;
// the main process shows only a URL where a prototype's dev server it runs answers. `picking`
// is whether pick mode is on, which the main process passes to the page's pick overlay.

/** Renderer to main process, through the preload: `{ type: WEB_VIEW, url, bounds, picking }`. */
export const WEB_VIEW = "web-view";
