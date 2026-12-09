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

// Following the build: the agent host checks GitHub and the main process, which owns the Mac's
// notifications, shows what it finds.

/** Agent host to main process: `{ type: BUILD_NOTICE, title, body }`, one macOS notification. */
export const BUILD_NOTICE = "build-notice";

// The Projects' dev URLs: the agent host reads them from home's `AGENTS.md`, and the main
// process, which opens the Build tab's links in the owner's browser, opens those and GitHub's only.

/** Agent host to main process: `{ type: DEV_URLS, urls }`, every dev URL home's `AGENTS.md` names now. */
export const DEV_URLS = "dev-urls";
