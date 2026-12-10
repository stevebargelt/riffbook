import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PACKAGE_REGISTRY, sandboxRules, type SandboxedProcess } from "./prototype-server";
import { sandboxWorld } from "./sandbox";

const srt = createRequire(__filename).resolve("@anthropic-ai/sandbox-runtime/dist/cli.js");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string, under = tmpdir()): string {
  const dir = mkdtempSync(path.join(under, prefix));
  made.push(dir);
  return dir;
}

/** Everything a command printed, and its exit code. */
function finished(child: SandboxedProcess): Promise<{ output: string; code: number | null }> {
  let output = "";
  child.onOutput((text) => (output += text));
  return new Promise((resolve) => child.onExit((code) => resolve({ output, code })));
}

/** A folder holding a `node` that prints what it was run with, as the owner's login shell's PATH would. */
function standInNode(): string {
  const bin = tempDir("riffbook-bin-");
  const node = path.join(bin, "node");
  writeFileSync(
    node,
    '#!/bin/sh\necho "node=$0"\nfor arg in "$@"; do echo "arg=$arg"; done\necho "ELECTRON_RUN_AS_NODE=${ELECTRON_RUN_AS_NODE-unset}"\necho "TMPDIR=$TMPDIR"\n',
  );
  chmodSync(node, 0o755);
  return bin;
}

describe("the sandbox a prototype's commands run in", () => {
  it("runs srt with the first node on the command's PATH, not Electron as Node", async () => {
    const folder = tempDir("riffbook-prototype-");
    const empty = tempDir("riffbook-empty-");
    const bin = standInNode();
    const later = standInNode();
    const world = sandboxWorld({ srt, temp: tempDir("riffbook-temp-") });

    const child = world.sandboxed("npm", ["install"], {
      cwd: folder,
      // A relative folder and one without node come first; the owner's node is found past them.
      env: { PATH: ["relative", empty, bin, later].join(path.delimiter), HOME: "/Users/owner" },
      rules: sandboxRules(folder, [PACKAGE_REGISTRY], "/userData"),
    });
    const { output, code } = await finished(child);

    expect(code).toBe(0);
    const lines = output.trim().split("\n");
    expect(lines[0]).toBe(`node=${path.join(bin, "node")}`);
    expect(lines.slice(1, 3)).toEqual([`arg=${srt}`, "arg=--settings"]);
    expect(lines.slice(4, 7)).toEqual(["arg=--", "arg=npm", "arg=install"]);
    // Nothing tells it to act as Electron; srt's own temp folder is one made for this command.
    expect(lines).toContain("ELECTRON_RUN_AS_NODE=unset");
    expect(output).toMatch(/^TMPDIR=.*[\\/]riffbook-temp-[^\\/]+[\\/]srt-[^\\/]+$/m);
  });

  it("starts nothing when the command's PATH has no node, and says so", () => {
    const folder = tempDir("riffbook-prototype-");
    const temp = tempDir("riffbook-temp-");
    const world = sandboxWorld({ srt, temp });
    const PATH = [tempDir("riffbook-empty-"), "/nowhere"].join(path.delimiter);

    expect(() =>
      world.sandboxed("npm", ["install"], {
        cwd: folder,
        env: { PATH, HOME: "/Users/owner" },
        rules: sandboxRules(folder, [PACKAGE_REGISTRY], "/userData"),
      }),
    ).toThrow(`There is no \`node\` on your login shell's PATH (${PATH}), which the sandbox runs on.`);
    // No temp folder is left behind for a command never started.
    expect(readdirSync(temp)).toEqual([]);
  });

  // The real Seatbelt sandbox, which CI's Linux cannot run: this runs in `pnpm check` on a Mac.
  // srt failed here under Electron as Node, making its proxy's socket (#75).
  it.runIf(process.platform === "darwin")(
    "on macOS, runs a command in the real sandbox: its proxy up, writing only in the folder and its temp folder",
    async () => {
      const folder = tempDir("riffbook-prototype-");
      const outside = tempDir("riffbook-outside-");
      // srt's socket path may be at most 104 bytes: its temp folder sits in a short one, as the
      // system's is on a Mac, not under the test world's longer one.
      const temp = tempDir("rb-", "/tmp");
      mkdirSync(path.join(folder, "src"));
      const world = sandboxWorld({ srt, temp });
      const PATH = process.env.PATH ?? "";

      const child = world.sandboxed(
        "sh",
        [
          "-c",
          [
            "echo proxy=$HTTPS_PROXY",
            "echo inside > src/inside.txt && echo wrote-inside",
            'echo temp > "$TMPDIR/temp.txt" && echo wrote-temp',
            `echo outside > ${JSON.stringify(path.join(outside, "escape.txt"))} || echo blocked-outside`,
          ].join("\n"),
        ],
        {
          cwd: folder,
          env: { PATH, HOME: process.env.HOME ?? "" },
          rules: sandboxRules(folder, [PACKAGE_REGISTRY], "/userData"),
        },
      );
      const { output, code } = await finished(child);

      expect(output).toMatch(/^proxy=http:\/\/.*localhost:\d+$/m);
      expect(output).toContain("wrote-inside");
      expect(output).toContain("wrote-temp");
      expect(output).toContain("blocked-outside");
      expect(output).not.toMatch(/EPERM|EACCES/);
      expect(code).toBe(0);
      expect(readFileSync(path.join(folder, "src", "inside.txt"), "utf8")).toBe("inside\n");
      expect(existsSync(path.join(outside, "escape.txt"))).toBe(false);
      // Its temp folder goes when it exits.
      expect(readdirSync(temp)).toEqual([]);
    },
    60_000,
  );
});

describe("the watch on a prototype's folder", () => {
  it("names each file that changes in it, in a folder within it too, relative to it", async () => {
    const folder = tempDir("riffbook-watched-");
    mkdirSync(path.join(folder, "src"));
    const world = sandboxWorld({ srt, temp: tmpdir() });
    const changed: Array<string | null> = [];
    const watcher = world.watch(folder, (file) => changed.push(file));
    try {
      writeFileSync(path.join(folder, "src", "App.tsx"), 'const n: number = "x";\n');
      await vi.waitFor(() => expect(changed).toContain(path.join("src", "App.tsx")));
    } finally {
      watcher.close();
    }
  });
});
