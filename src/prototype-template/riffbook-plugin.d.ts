// Types for riffbook-plugin.js. Only what Vite and Riffbook's tests call; the plugin is Vite's to run.

/** What the dev server prints before each error's JSON on stdout. */
export const ERROR_LINE: "riffbook:error";

/** What the dev server prints before each pick's JSON on stdout. */
export const PICK_LINE: "riffbook:pick";

/** The window message that turns pick mode on or off: `{ type: PICK_MODE, on }`. */
export const PICK_MODE: "riffbook:pick-mode";

/** The most of a picked element's HTML sent. */
export const PICK_HTML_LIMIT: 2000;

/** An error the page or Vite reports, as printed after `riffbook:error ` on stdout. */
export interface PrototypeErrorLine {
  kind: "build" | "runtime";
  message: string;
}

/** The part of Vite's logger the plugin wraps: each error Vite logs, with its cause when it has one. */
export interface ViteLogger {
  error(msg: string, options?: { error?: unknown }): void;
}

export interface RiffbookPlugin {
  name: "riffbook";
  apply: "serve";
  enforce: "pre";
  configResolved(config: { root: string; logger: ViteLogger }): void;
  /** Vite calls it when a watched file changes. */
  watchChange(): void;
  transform(code: string, id: string): { code: string; map: null } | null;
  resolveId(id: string): string | null;
  load(id: string): string | null;
  transformIndexHtml(): { tag: string; attrs: Record<string, string>; injectTo: string }[];
  configureServer(server: { ws: { on(event: string, listener: (data: unknown) => void): void } }): void;
}

/** The plugin. `report` gets each error line; it prints to stdout unless given, which is where Riffbook reads it. */
export default function riffbook(options?: { report?: (line: string) => void }): RiffbookPlugin;

/** `code` with `data-rb-loc="<file>:<line>:<column>"` on each HTML element in its JSX. */
export function tagJsx(code: string, file: string): string;
