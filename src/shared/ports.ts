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
