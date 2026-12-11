// The real world a prototype's dev server runs in: each command in its own sandbox through the
// `srt` command of `@anthropic-ai/sandbox-runtime` (Seatbelt on macOS), run by the owner's Node,
// with a temp folder of its own, a watch on the prototype's folder, and a free port from the OS.

import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import * as path from "node:path";
import type { PrototypeServerWorld } from "./prototype-server";

/**
 * The `node` on `PATH`: the first executable file of that name in its absolute folders, in order,
 * or `undefined` when there is none.
 */
function nodeOnPath(PATH: string): string | undefined {
  for (const folder of PATH.split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    const node = path.join(folder, "node");
    try {
      accessSync(node, constants.X_OK);
      if (statSync(node).isFile()) return node;
    } catch {
      // Not here; the next folder.
    }
  }
  return undefined;
}

/**
 * `file` as the sandbox sees it: an absolute path with every symlink in it resolved (macOS's
 * `/var` is `/private/var`, and Seatbelt matches only the real path), as far as it exists, with
 * the rest kept as written. Any other path (`~/.ssh`, which `srt` reads against `HOME`) is kept.
 */
function realPath(file: string): string {
  if (!path.isAbsolute(file)) return file;
  const rest: string[] = [];
  let at = path.resolve(file);
  for (;;) {
    try {
      return path.join(realpathSync(at), ...rest);
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return file;
      rest.unshift(path.basename(at));
      at = parent;
    }
  }
}

/**
 * The longest name `srt` gives its proxy's socket in its `TMPDIR`: `srt-mux-<pid>-<n>.sock`, with
 * a macOS pid at most 99999.
 */
const SOCKET_NAME = "srt-mux-99999-zz.sock";
/** The most bytes a socket's path may have on macOS (`sun_path`), its closing NUL among them. */
const SOCKET_PATH_LIMIT = 104;

/**
 * Where a command's own temp folder (`srt-XXXXXX`) is made: `temp`, resolved, unless the socket's
 * path in it would be too long for macOS (as under a long `TMPDIR` in `/var/folders`), then `/tmp`,
 * resolved too.
 */
function tempBase(temp: string): string {
  const resolved = realPath(temp);
  const socket = path.join(resolved, "srt-XXXXXX", SOCKET_NAME);
  return Buffer.byteLength(socket) < SOCKET_PATH_LIMIT ? resolved : realPath("/tmp");
}

/**
 * The owner's `node`, the first on the command's `PATH` (their login shell's, where `npm` finds
 * it too), runs the sandbox's `srt` script. Not Electron's binary as Node: under it, `srt` cannot
 * make its proxy's socket on macOS (`listen EPERM …/srt-mux-<pid>-0.sock`, #75). A command whose
 * `PATH` has no `node` is not started: `sandboxed` throws, saying so. Each command gets a temp
 * folder of its own in `temp` (the system's temp folder; in `/tmp` when `temp` is too long for the
 * socket below), removed when it exits, which holds:
 * - its rules, the settings file `srt` reads;
 * - `srt`'s own temp files, its proxy's socket among them (`srt` makes it in its `TMPDIR`, so this
 *   is never left to whatever temp folder the environment names, or none); the folder's name is
 *   kept short, as a socket's path may be at most 104 bytes on macOS;
 * - `tmp`, the command's temp folder (`srt` hands it on as `TMPDIR`, or `/tmp/claude`, which it
 *   never makes, when not told), which it may write besides what its rules allow and what `srt`
 *   always allows (stdio, `/dev/null`, `/tmp/claude`, `~/.npm/_logs`).
 * Every absolute path in the rules, and the temp folders, are handed to `srt` resolved through
 * symlinks: on macOS a rule naming `/var/folders/…` would never match the `/private/var/folders/…`
 * a write is checked against, and the write is refused.
 */
export function sandboxWorld(options: { srt: string; temp: string }): PrototypeServerWorld {
  return {
    sandboxed(command, args, { cwd, env, rules }) {
      const node = nodeOnPath(env.PATH ?? "");
      if (!node) {
        throw new Error(
          `There is no \`node\` on your login shell's PATH (${env.PATH ?? ""}), which the sandbox runs on.`,
        );
      }
      const dir = mkdtempSync(path.join(tempBase(options.temp), "srt-"));
      const settings = path.join(dir, "srt-settings.json");
      const commandTemp = path.join(dir, "tmp");
      try {
        mkdirSync(commandTemp);
        const { denyRead, allowWrite, denyWrite } = rules.filesystem;
        const filesystem = {
          denyRead: denyRead.map(realPath),
          allowWrite: [...allowWrite, commandTemp].map(realPath),
          denyWrite: denyWrite.map(realPath),
        };
        writeFileSync(settings, JSON.stringify({ ...rules, filesystem }));
      } catch (cause) {
        // Not started, so never exits: the half-made folder goes now. The caller hears the throw.
        rmSync(dir, { recursive: true, force: true });
        throw cause;
      }
      const child = spawn(node, [options.srt, "--settings", settings, "--", command, ...args], {
        cwd,
        env: { ...env, TMPDIR: dir, CLAUDE_CODE_TMPDIR: commandTemp },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      let exited = false;
      const exits: Array<(code: number | null) => void> = [];
      const exit = (code: number | null) => {
        if (exited) return;
        exited = true;
        rmSync(dir, { recursive: true, force: true });
        exits.forEach((handler) => handler(code));
      };
      child.on("exit", (code) => exit(code));
      // One that cannot start at all (its `node` gone since, say) exits with no code.
      child.on("error", () => exit(null));
      return {
        onOutput(handler) {
          child.stdout.on("data", handler);
          child.stderr.on("data", handler);
        },
        onExit: (handler) => exits.push(handler),
        kill: () => child.kill("SIGTERM"),
      };
    },
    watch(folder, change) {
      const watcher = watch(folder, { recursive: true }, (_event, file) => change(file));
      // A watch that fails (its folder gone, say) only stops checking again.
      watcher.on("error", () => watcher.close());
      return { close: () => watcher.close() };
    },
    freePort: () =>
      new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          server.close(() =>
            typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port")),
          );
        });
      }),
    modified: (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs,
  };
}
