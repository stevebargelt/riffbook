// The real world a prototype's dev server runs in: each command in its own sandbox through the
// `srt` command of `@anthropic-ai/sandbox-runtime` (Seatbelt on macOS), run by Electron as Node,
// and a free port from the OS.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { PrototypeServerWorld } from "./prototype-server";

/**
 * `node` runs the sandbox's `srt` script: Electron's own binary, told to act as Node. Each
 * command's rules go to `srt` as a settings file of its own, removed when the command exits.
 */
export function sandboxWorld(options: { node: string; srt: string }): PrototypeServerWorld {
  return {
    sandboxed(command, args, { cwd, env, rules }) {
      const dir = mkdtempSync(path.join(tmpdir(), "riffbook-sandbox-"));
      const settings = path.join(dir, "srt-settings.json");
      writeFileSync(settings, JSON.stringify(rules));
      const child = spawn(options.node, [options.srt, "--settings", settings, "--", command, ...args], {
        cwd,
        env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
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
      // One that cannot start at all (no Electron binary, say) exits with no code.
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
    exists: (file) => statSync(file, { throwIfNoEntry: false }) !== undefined,
  };
}
