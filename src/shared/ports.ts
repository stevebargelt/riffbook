// The names the processes use to hand the renderer's MessagePort along. The main process
// sends the agent host `{ type: RENDERER_PORT }` with one end, and sends the preload the
// other end on the IPC channel ENGINE_PORT, which the preload posts on to the page under
// the same name. One spelling here, so no process can listen for a name another never sends.

/** What the main process posts to the agent host with the agent host's end of the port. */
export const RENDERER_PORT = "renderer-port";

/** The IPC channel, then the window message, that carries the renderer's end of the port. */
export const ENGINE_PORT = "engine-port";

/** The agent host's command-line flag, followed by Electron's app data folder (where keys live). */
export const USER_DATA_ARG = "--user-data";
