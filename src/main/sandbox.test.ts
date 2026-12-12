import {
  chmodSync,
  realpathSync,
  symlinkSync,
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

/**
 * A temp folder reached through a symlink, as the test world's is, but short enough that srt's
 * socket path fits in it: the test world's is as long as a Mac's, where srt goes to `/tmp` (#108).
 */
function shortTemp(): string {
  const base = tempDir("rb-", "/tmp");
  mkdirSync(path.join(base, "real"));
  symlinkSync(path.join(base, "real"), path.join(base, "t"));
  return path.join(base, "t");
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
    '#!/bin/sh\necho "node=$0"\nfor arg in "$@"; do echo "arg=$arg"; done\necho "ELECTRON_RUN_AS_NODE=${ELECTRON_RUN_AS_NODE-unset}"\necho "TMPDIR=$TMPDIR"\nIFS= read -r settings < "$3"; echo "settings=$settings"\n',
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
    const temp = shortTemp();
    const world = sandboxWorld({ srt, temp });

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
    const tmp = /^TMPDIR=(.*)$/m.exec(output)![1]!;
    expect(path.dirname(tmp)).toBe(realpathSync(temp));
    expect(path.basename(tmp)).toMatch(/^srt-[^\\/]+$/);
  });

  it("gives srt every path resolved through symlinks, as the sandbox matches only real paths", async () => {
    // The test world's temp folder is reached through a symlink, as macOS's `/var/folders` is.
    const folder = tempDir("riffbook-prototype-");
    const real = tempDir("riffbook-real-");
    const linked = path.join(tempDir("riffbook-link-"), "app-data");
    symlinkSync(real, linked);
    const temp = shortTemp();
    const world = sandboxWorld({ srt, temp });

    const child = world.sandboxed("npm", ["install"], {
      cwd: folder,
      env: { PATH: standInNode(), HOME: "/Users/owner" },
      // appData through the symlink, one folder in it not made yet, and paths in `~` as srt reads them.
      rules: {
        ...sandboxRules(folder, [PACKAGE_REGISTRY], linked),
        filesystem: {
          ...sandboxRules(folder, [PACKAGE_REGISTRY], linked).filesystem,
          denyWrite: [path.join(linked, "not-yet", "file")],
        },
      },
    });
    const { output, code } = await finished(child);

    expect(code).toBe(0);
    const settings = JSON.parse(/^settings=(.*)$/m.exec(output)![1]!);
    const tmp = /^TMPDIR=(.*)$/m.exec(output)![1]!;
    expect(folder).not.toBe(realpathSync(folder));
    expect(settings.filesystem.allowWrite).toEqual([realpathSync(folder), path.join(tmp, "tmp")]);
    // srt's own temp folder, its socket's, is made in the real temp folder too.
    expect(path.dirname(tmp)).toBe(realpathSync(temp));
    expect(settings.filesystem.denyRead).toContain(realpathSync(real));
    expect(settings.filesystem.denyRead).not.toContain(linked);
    expect(settings.filesystem.denyRead).toContain("~/.ssh");
    expect(settings.filesystem.denyWrite).toEqual([path.join(realpathSync(real), "not-yet", "file")]);
  });

  it("makes srt's temp folder where its proxy's socket path fits macOS's 104 bytes, even when the temp folder named is long", async () => {
    // A TMPDIR as long as the owner's `/var/folders/…/T/` with the test world's folders in it.
    const long = path.join(tempDir("riffbook-temp-"), "a".repeat(40), "b".repeat(40));
    mkdirSync(long, { recursive: true });
    const world = sandboxWorld({ srt, temp: long });

    const child = world.sandboxed("npm", ["install"], {
      cwd: tempDir("riffbook-prototype-"),
      env: { PATH: standInNode(), HOME: "/Users/owner" },
      rules: sandboxRules(tempDir("riffbook-prototype-"), [PACKAGE_REGISTRY], "/userData"),
    });
    const { output, code } = await finished(child);

    expect(code).toBe(0);
    const tmp = /^TMPDIR=(.*)$/m.exec(output)![1]!;
    // The longest name srt gives its socket there: `srt-mux-<pid>-<n>.sock`, a macOS pid at most 99999.
    expect(Buffer.byteLength(path.join(tmp, "srt-mux-99999-zz.sock"))).toBeLessThan(104);
    // In `/tmp`, as the system has it.
    expect(path.dirname(tmp)).toBe(realpathSync("/tmp"));
    // Its temp folder still goes when it exits.
    expect(existsSync(tmp)).toBe(false);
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

  // The real Seatbelt sandbox, which Linux cannot run: this runs in `pnpm check` on a Mac and in
  // CI's `sandbox-macos` job.
  // srt failed here under Electron as Node, making its proxy's socket (#75).
  it.runIf(process.platform === "darwin")(
    "on macOS, runs a command in the real sandbox: its proxy up, writing only in the folder and its temp folder",
    async () => {
      const folder = tempDir("riffbook-prototype-");
      const outside = tempDir("riffbook-outside-");
      // Under the test world's temp folder: reached through a symlink, as `/var/folders` is, and
      // too long for srt's socket path (104 bytes at most) on a Mac (#94).
      const temp = tempDir("riffbook-temp-");
      mkdirSync(path.join(folder, "src"));
      const world = sandboxWorld({ srt, temp });
      const PATH = process.env.PATH ?? "";

      const child = world.sandboxed(
        "sh",
        [
          "-c",
          [
            "echo proxy=$HTTPS_PROXY",
            "echo tmpdir=$TMPDIR",
            "echo inside > src/inside.txt && echo wrote-inside",
            'echo temp > "$TMPDIR/temp.txt" && echo wrote-temp',
            // Seatbelt refusing this write is the sandbox working: its "Operation not permitted"
            // is kept out of the output, so one from any other step still fails the test (#108).
            `{ echo outside > ${JSON.stringify(path.join(outside, "escape.txt"))}; } 2>/dev/null || echo blocked-outside`,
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
      // Its temp folder is made in `/tmp`, where the socket's path fits, and goes when it exits;
      // nothing is left in the one named (#108).
      const own = path.join(realpathSync("/tmp"), "srt-");
      const tmp = /^tmpdir=(.*)$/m.exec(output)![1]!;
      expect(tmp.slice(0, own.length)).toBe(own);
      expect(existsSync(own + tmp.slice(own.length).split(path.sep)[0])).toBe(false);
      expect(readdirSync(temp)).toEqual([]);
      expect(output).not.toMatch(/Operation not permitted/);
    },
    60_000,
  );
});

describe("the watch on a prototype's folder", () => {
  // TEMPORARY (#124): 20 runs in a row on CI's macOS runner; reverted in the next commit.
  it(
    "names each file that changes in it, in a folder within it too, relative to it",
    { repeats: 19 },
    async () => {
      const folder = tempDir("riffbook-watched-");
      mkdirSync(path.join(folder, "src"));
      const world = sandboxWorld({ srt, temp: tmpdir() });
      const changed: Array<string | null> = [];
      const watcher = world.watch(folder, (file) => changed.push(file));
      try {
        // macOS's FSEvents starts a watch some time after `fs.watch` returns, and drops what changes
        // before then (#124). Riffbook's own first `tsc` runs after the watch starts, so it sees such
        // a change; this test waits instead until the watch names a change of its own before writing.
        const probe = path.join(folder, "ready");
        let probes = 0;
        await vi.waitFor(
          () => {
            writeFileSync(probe, String(++probes));
            expect(changed).toContain("ready");
          },
          { timeout: 30_000, interval: 100 },
        );
        changed.length = 0;
        writeFileSync(path.join(folder, "src", "App.tsx"), 'const n: number = "x";\n');
        await vi.waitFor(() => expect(changed).toContain(path.join("src", "App.tsx")), {
          timeout: 30_000,
          interval: 50,
        });
      } finally {
        watcher.close();
      }
    },
    70_000,
  );
});
