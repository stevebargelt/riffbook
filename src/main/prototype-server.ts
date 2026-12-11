// A prototype's dev server, which the main process runs: its packages installed, then Vite on a
// port Riffbook picks with `tsc --noEmit` beside it after each change, each inside the sandbox
// (`@anthropic-ai/sandbox-runtime`: writes only to the prototype's folder, network only to an
// allow-list). It reads what they print: the URL Vite answers at, the `riffbook:error` and
// `riffbook:pick` lines Riffbook's Vite plugin prints, and `tsc`'s errors.

import * as path from "node:path";
import type { PickedElement } from "../engine/adapters";
// What Riffbook's Vite plugin prints before each error's and pick's JSON, and the most of a
// picked element's HTML it sends (with its "…"), read from the plugin itself.
import { ERROR_LINE, PICK_HTML_LIMIT, PICK_LINE } from "../prototype-template/riffbook-plugin.js";

/** What the sandbox lets a command do: the settings `srt` reads. */
export interface SandboxRules {
  network: { allowedDomains: string[]; deniedDomains: string[]; allowLocalBinding: boolean };
  filesystem: { denyRead: string[]; allowWrite: string[]; denyWrite: string[] };
}

/** A command running in the sandbox. */
export interface SandboxedProcess {
  /** Called with each chunk it prints, on stdout or stderr. */
  onOutput(handler: (text: string) => void): void;
  /** Called once when it exits, with its exit code (null if killed by a signal). */
  onExit(handler: (code: number | null) => void): void;
  kill(): void;
}

export interface PrototypeServerWorld {
  /** Runs `command` with `args` in `cwd` inside a sandbox held to `rules`, with `env`. */
  sandboxed(
    command: string,
    args: string[],
    options: { cwd: string; env: Record<string, string>; rules: SandboxRules },
  ): SandboxedProcess;
  /**
   * Watches `folder` and everything in it, calling `change` with the path, relative to `folder`, of
   * each file that changes (or null when it cannot say which), until closed.
   */
  watch(folder: string, change: (file: string | null) => void): { close(): void };
  /** A free port on 127.0.0.1. */
  freePort(): Promise<number>;
  /** When `file` was last modified, in ms since the epoch, or `undefined` if it does not exist. */
  modified(file: string): number | undefined;
}

/** What a running dev server tells the prototype's Job. */
export interface PrototypeServerCalls {
  ready(url: string): void;
  error(message: string): void;
  /** The owner picked an element in the prototype's page, in pick mode. */
  pick(element: PickedElement): void;
}

/** The package registry the install may reach: the only network a prototype's processes get. */
export const PACKAGE_REGISTRY = "registry.npmjs.org";

/**
 * Whether the prototype's packages are installed: npm writes `node_modules/.package-lock.json` last
 * in a finished install (a failed one leaves a `node_modules` without it), and a `package.json` the
 * Job changed after it wants another.
 */
function installed(world: PrototypeServerWorld, folder: string): boolean {
  const finished = world.modified(path.join(folder, "node_modules", ".package-lock.json"));
  const wanted = world.modified(path.join(folder, "package.json"));
  return finished !== undefined && (wanted === undefined || wanted <= finished);
}

/**
 * The most of a picked element's source location and selector passed on. The plugin's are far
 * shorter; the page is a Job's code, and these go into every Job's turn and the transcript.
 */
const PICK_NAME_LIMIT = 500;

/**
 * Starts the dev server for the prototype in `folder`. `PATH` is the owner's login shell's, where
 * `npm` and `node` are; `HOME` is the owner's home folder, which the sandbox's `~` means;
 * `appData` is Riffbook's own, which holds the owner's keys and which the sandbox hides.
 * Installs the prototype's packages first, unless an install has finished since `package.json`
 * last changed; then runs Vite on a free port and, beside it, `tsc --noEmit` once and again after
 * each change in the folder (outside `node_modules` and `.git`). `ready` gets Vite's URL the first
 * time it prints it; `error` gets each build or runtime error the plugin reports, each check's
 * errors (unless they are the last check's), a check that fails naming none, a failed install, Vite
 * stopping on its own, and a command the sandbox could not start at all. `stop` kills them all and
 * stops watching, and no call comes after it.
 */
export function startPrototypeServer(
  world: PrototypeServerWorld,
  options: { folder: string; PATH: string; HOME: string; appData: string },
  calls: PrototypeServerCalls,
): { stop(): void } {
  const { folder } = options;
  let stopped = false;
  let stopWatching = () => {};
  const running = new Set<SandboxedProcess>();
  const env = {
    PATH: options.PATH,
    HOME: options.HOME,
    // npm's cache in the prototype's own (ignored) `node_modules`, the one place it may write, and
    // none of the owner's npm config, whose tokens the sandbox hides.
    npm_config_cache: path.join(folder, "node_modules", ".npm-cache"),
    npm_config_userconfig: path.join(folder, ".npmrc"),
    npm_config_update_notifier: "false",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
  };
  const run = (command: string, args: string[], network: string[]) => {
    const child = world.sandboxed(command, args, {
      cwd: folder,
      env,
      rules: sandboxRules(folder, network, options.appData),
    });
    running.add(child);
    child.onExit(() => running.delete(child));
    return child;
  };
  const report = (message: string) => {
    if (!stopped) calls.error(message);
  };

  const install = () =>
    new Promise<boolean>((resolve) => {
      if (installed(world, folder)) return resolve(true);
      const child = run("npm", ["install", "--no-audit", "--no-fund"], [PACKAGE_REGISTRY]);
      let output = "";
      child.onOutput((text) => (output += text));
      child.onExit((code) => {
        if (code !== 0) report(`Installing the prototype's packages failed:\n${tail(output)}`);
        resolve(code === 0);
      });
    });

  const serve = async () => {
    if (!(await install()) || stopped) return;
    const port = await world.freePort();
    if (stopped) return;
    const bin = (name: string) => path.join(folder, "node_modules", ".bin", name);

    const vite = run(bin("vite"), ["--host", "127.0.0.1", "--port", String(port), "--strictPort"], []);
    const url = `http://127.0.0.1:${port}/`;
    let answered = false;
    let viteOutput = "";
    vite.onOutput(
      lines((line) => {
        viteOutput += line + "\n";
        if (line.startsWith(ERROR_LINE + " ")) return report(pluginError(line.slice(ERROR_LINE.length + 1)));
        if (line.startsWith(PICK_LINE + " ")) {
          const element = pickedElement(line.slice(PICK_LINE.length + 1));
          if (element && !stopped) calls.pick(element);
          return;
        }
        if (!answered && line.includes(url.slice(0, -1))) {
          answered = true;
          if (!stopped) calls.ready(url);
        }
      }),
    );
    vite.onExit((code) =>
      report(`The prototype's dev server stopped (exit code ${code}):\n${tail(viteOutput)}`),
    );

    // TypeScript 7's `tsc --watch` never checks again after a file changes (#92), so Riffbook
    // watches the folder and runs `tsc` once now and again after each change; changes made during
    // a check make one more check after it. The same errors twice running are told once.
    let checking = false;
    let again = false;
    let told = "";
    const typecheck = () => {
      if (stopped) return;
      if (checking) {
        again = true;
        return;
      }
      // A later check starts from the watch, where a throw would reach no one: the Job hears it, and
      // the next change checks again.
      let tsc: SandboxedProcess;
      try {
        tsc = run(bin("tsc"), ["--noEmit", "--pretty", "false"], []);
      } catch (cause) {
        again = false;
        return report(
          `TypeScript could not check the prototype:\n${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
      checking = true;
      const errors: string[] = [];
      tsc.onOutput(
        lines((line) => {
          if (line.trim() && !/^Found \d+ errors?\b/.test(line)) errors.push(line);
        }),
      );
      tsc.onExit((code) => {
        checking = false;
        // Only `stop` kills a check, and nothing is told after it: no code means it never started.
        const message = code === null ? "" : errors.join("\n");
        if (message && message !== told) report(`TypeScript reports:\n${message}`);
        else if (!message && code !== 0)
          report(`TypeScript could not check the prototype (exit code ${code}).`);
        told = message;
        if (again) {
          again = false;
          typecheck();
        }
      });
    };
    const watcher = world.watch(folder, (file) => {
      if (file === null || !/^(node_modules|\.git)([\\/]|$)/.test(file)) typecheck();
    });
    stopWatching = () => watcher.close();
    typecheck();
  };
  // The sandbox may fail to start a command at all (no temp folder for it, say): the Job hears why.
  serve().catch((cause: unknown) =>
    report(
      `The prototype's dev server could not start:\n${cause instanceof Error ? cause.message : String(cause)}`,
    ),
  );

  return {
    stop() {
      stopped = true;
      stopWatching();
      for (const child of running) child.kill();
      running.clear();
    },
  };
}

/**
 * The sandbox a prototype's processes run in: they read what the owner can, except their keys and
 * credentials, Riffbook's own (in `~/.config/riffbook` and `appData`) among them; they write only in `folder`; they reach only `network` (and, on macOS, local ports,
 * so the dev server can listen).
 */
export function sandboxRules(folder: string, network: string[], appData: string): SandboxRules {
  return {
    network: { allowedDomains: network, deniedDomains: [], allowLocalBinding: true },
    filesystem: {
      denyRead: [
        "~/.ssh",
        "~/.aws",
        "~/.config/gh",
        "~/.claude",
        "~/.npmrc",
        "~/.netrc",
        "~/.git-credentials",
        // The owner's voice keys, in their `.env`.
        "~/.config/riffbook",
        appData,
      ],
      allowWrite: [folder],
      denyWrite: [],
    },
  };
}

/** One message for the Job from the JSON of a `riffbook:error` line. */
function pluginError(json: string): string {
  try {
    const { kind, message } = JSON.parse(json) as { kind?: unknown; message?: unknown };
    return `${kind === "build" ? "Build" : "Runtime"} error:\n${String(message)}`;
  } catch {
    return `Error:\n${json}`;
  }
}

/**
 * The element of a `riffbook:pick` line's JSON, or undefined if it is not one: the page is code a
 * Job wrote, so what it sends is checked here. Its HTML is cut to the plugin's limit.
 */
function pickedElement(json: string): PickedElement | undefined {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof data !== "object" || data === null) return undefined;
  const { loc, selector, html, bounds } = data as Record<string, unknown>;
  if (loc !== null && typeof loc !== "string") return undefined;
  if (typeof selector !== "string" || typeof html !== "string") return undefined;
  if (typeof bounds !== "object" || bounds === null) return undefined;
  const { x, y, width, height } = bounds as Record<string, unknown>;
  const numbers = [x, y, width, height];
  if (!numbers.every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
  const cut = (text: string, limit: number) => (text.length > limit + 1 ? text.slice(0, limit) + "…" : text);
  return {
    loc: loc === null ? null : cut(loc, PICK_NAME_LIMIT),
    selector: cut(selector, PICK_NAME_LIMIT),
    html: cut(html, PICK_HTML_LIMIT),
    bounds: { x: x as number, y: y as number, width: width as number, height: height as number },
  };
}

/** Turns chunks of output into whole lines, without ANSI colour codes. */
function lines(handle: (line: string) => void): (text: string) => void {
  let pending = "";
  return (text) => {
    pending += text;
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() ?? "";
    // Drops the terminal's colour codes (ESC [ … m).
    // eslint-disable-next-line no-control-regex
    for (const part of parts) handle(part.replace(/\x1b\[[0-9;]*m/g, ""));
  };
}

/** The last lines of `output`, enough to say why without flooding the Job. */
function tail(output: string): string {
  return output.trim().split("\n").slice(-30).join("\n");
}
