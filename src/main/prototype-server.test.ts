// The prototype's dev server through `startPrototypeServer`, with a stand-in sandbox at the
// process boundary: each command it starts is recorded, and the test prints for it and ends it.

import { describe, expect, it } from "vitest";
import type { PickedElement } from "../engine/adapters";
import {
  PACKAGE_REGISTRY,
  startPrototypeServer,
  type PrototypeServerWorld,
  type SandboxRules,
} from "./prototype-server";

const FOLDER = "/Users/owner/code/worktrees/plants/riffbook-s1/prototype";
const PATH = "/opt/homebrew/bin:/usr/bin:/bin";
const APP_DATA = "/Users/owner/Library/Application Support/riffbook";
/** What TypeScript 7's `tsc --noEmit --pretty false` prints for two errors, from a real run. */
const TSC_ERRORS =
  "src/App.tsx(2,7): error TS2322: Type 'string' is not assignable to type 'number'.\n" +
  "src/App.tsx(3,7): error TS2322: Type 'number' is not assignable to type 'string'.\n";

interface Started {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  rules: SandboxRules;
  print(text: string): void;
  exit(code: number | null): void;
  killed: boolean;
}

/** `installed`: an install finished; `changed`: the Job changed `package.json` after it. */
type Packages = { installed: boolean; changed?: boolean; port?: number; cannotSandbox?: string };

function standInWorld(options: Packages) {
  const started: Started[] = [];
  // The folders watched, each with its handler, until closed.
  const watching: Array<{ folder: string; change(file: string | null): void; closed: boolean }> = [];
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const world: PrototypeServerWorld = {
    sandboxed(command, args, { cwd, env, rules }) {
      // The real one makes a temp folder for each command before it starts it, which can fail.
      if (options.cannotSandbox) throw new Error(options.cannotSandbox);
      const output: Array<(text: string) => void> = [];
      const exits: Array<(code: number | null) => void> = [];
      const record: Started = {
        command,
        args,
        cwd,
        env,
        rules,
        print: (text) => output.forEach((h) => h(text)),
        exit: (code) => exits.forEach((h) => h(code)),
        killed: false,
      };
      started.push(record);
      return {
        onOutput: (h) => output.push(h),
        onExit: (h) => exits.push(h),
        kill: () => {
          record.killed = true;
          record.exit(null);
        },
      };
    },
    watch(folder, change) {
      const watcher = { folder, change, closed: false };
      watching.push(watcher);
      return { close: () => (watcher.closed = true) };
    },
    freePort: () => Promise.resolve(options.port ?? 51234),
    // A finished install leaves npm's `.package-lock.json`; a failed one leaves `node_modules` without it.
    modified: (file) =>
      file === `${FOLDER}/package.json`
        ? options.changed
          ? 3000
          : 1000
        : file === `${FOLDER}/node_modules` ||
            (options.installed && file === `${FOLDER}/node_modules/.package-lock.json`)
          ? 2000
          : undefined,
  };
  const named = (name: string) => started.find((s) => s.command.endsWith(name))!;
  /** Every TypeScript check started, in order. */
  const checks = () => started.filter((s) => s.command.endsWith("/tsc"));
  /** A file in the prototype's folder changes, as the real watcher reports it. */
  const change = (file: string | null) => watching.filter((w) => !w.closed).forEach((w) => w.change(file));
  return { world, started, settle, named, checks, change, watching };
}

function start(options: Packages) {
  const stand = standInWorld(options);
  const ready: string[] = [];
  const errors: string[] = [];
  const picks: PickedElement[] = [];
  const server = startPrototypeServer(
    stand.world,
    { folder: FOLDER, PATH, HOME: "/Users/owner", appData: APP_DATA },
    {
      ready: (url) => ready.push(url),
      error: (message) => errors.push(message),
      pick: (element) => picks.push(element),
    },
  );
  return { ...stand, ready, errors, picks, server };
}

describe("a prototype's dev server", () => {
  it("installs the prototype's packages first, in the sandbox, reaching only the package registry", async () => {
    const { started, settle } = start({ installed: false });
    await settle();

    expect(started.map((s) => [s.command, ...s.args])).toEqual([
      ["npm", "install", "--no-audit", "--no-fund"],
    ]);
    const [install] = started;
    expect(install!.cwd).toBe(FOLDER);
    expect(install!.env.PATH).toBe(PATH);
    // The owner's home, which the sandbox's `~` in its rules means.
    expect(install!.env.HOME).toBe("/Users/owner");
    expect(install!.rules.network.allowedDomains).toEqual([PACKAGE_REGISTRY]);
    // npm's cache is inside the folder it may write to, not the owner's ~/.npm.
    expect(install!.env.npm_config_cache).toBe(`${FOLDER}/node_modules/.npm-cache`);
    expect(install!.env.npm_config_userconfig).toBe(`${FOLDER}/.npmrc`);
  });

  it("runs Vite on the port Riffbook picks and a TypeScript check beside it once the install succeeds", async () => {
    const { started, settle } = start({ installed: false, port: 50123 });
    await settle();
    started[0]!.exit(0);
    await settle();

    expect(started.slice(1).map((s) => [s.command, ...s.args])).toEqual([
      [`${FOLDER}/node_modules/.bin/vite`, "--host", "127.0.0.1", "--port", "50123", "--strictPort"],
      // Once, not `--watch`: TypeScript 7's watch never checks again after a file changes (#92).
      [`${FOLDER}/node_modules/.bin/tsc`, "--noEmit", "--pretty", "false"],
    ]);
  });

  it("holds every command to writing only in the prototype's folder; only the install reaches the network", async () => {
    const { started, settle } = start({ installed: false });
    await settle();
    started[0]!.exit(0);
    await settle();

    for (const s of started) {
      expect(s.rules.filesystem.allowWrite).toEqual([FOLDER]);
      expect(s.rules.filesystem.denyWrite).toEqual([]);
      // The owner's credentials, and Riffbook's own keys: their .env and the saved ones.
      expect(s.rules.filesystem.denyRead).toEqual(
        expect.arrayContaining(["~/.ssh", "~/.claude", "~/.git-credentials", "~/.config/riffbook", APP_DATA]),
      );
      // Only what it needs, so none of the owner's voice keys, wherever they were set.
      expect(Object.keys(s.env).sort()).toEqual([
        "FORCE_COLOR",
        "HOME",
        "NO_COLOR",
        "PATH",
        "npm_config_cache",
        "npm_config_update_notifier",
        "npm_config_userconfig",
      ]);
      // So Vite can listen on the port, on macOS.
      expect(s.rules.network.allowLocalBinding).toBe(true);
    }
    expect(started.slice(1).map((s) => s.rules.network.allowedDomains)).toEqual([[], []]);
  });

  it("skips the install when the prototype already has its packages", async () => {
    const { started, settle } = start({ installed: true });
    await settle();
    expect(started.map((s) => s.command.split("/").pop())).toEqual(["vite", "tsc"]);
  });

  it("installs again when the Job changed package.json after the last install", async () => {
    const { started, settle } = start({ installed: true, changed: true });
    await settle();
    expect(started.map((s) => [s.command, ...s.args])).toEqual([
      ["npm", "install", "--no-audit", "--no-fund"],
    ]);
  });

  it("tells the Job why the install failed, and starts no dev server", async () => {
    const { started, settle, errors, ready } = start({ installed: false });
    await settle();
    started[0]!.print("npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope\n");
    started[0]!.exit(1);
    await settle();

    expect(started).toHaveLength(1);
    expect(ready).toEqual([]);
    expect(errors).toEqual([
      "Installing the prototype's packages failed:\nnpm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope",
    ]);
  });

  it("tells the Job when the sandbox cannot start the install or the dev server at all", async () => {
    for (const installed of [false, true]) {
      const { started, settle, errors, ready } = start({
        installed,
        cannotSandbox: "ENOENT: no such file or directory, mkdtemp '/tmp/claude/srt-XXXXXX'",
      });
      await settle();

      expect(started).toEqual([]);
      expect(ready).toEqual([]);
      expect(errors).toEqual([
        "The prototype's dev server could not start:\nENOENT: no such file or directory, mkdtemp '/tmp/claude/srt-XXXXXX'",
      ]);
    }
  });

  it("is ready at Vite's URL once Vite prints it, coloured or not, and only once", async () => {
    const { settle, named, ready } = start({ installed: true, port: 50123 });
    await settle();
    const vite = named("vite");
    vite.print("  VITE v8.4.2  ready in 312 ms\n\n");
    expect(ready).toEqual([]);
    vite.print("  ➜  Local:   \x1b[36mhttp://127.0.0.1:\x1b[1m50123\x1b[22m/\x1b[39m\n");
    vite.print("  ➜  Local:   http://127.0.0.1:50123/\n");

    expect(ready).toEqual(["http://127.0.0.1:50123/"]);
  });

  it("hands the Job each build and runtime error Riffbook's Vite plugin prints, even split across chunks", async () => {
    const { settle, named, errors } = start({ installed: true });
    await settle();
    const vite = named("vite");
    vite.print('riffbook:error {"kind":"runtime","message":"Error: boom\\n    at App (src/App.tsx:2:9)"}\n');
    vite.print('riffbook:error {"kind":"build","mess');
    vite.print('age":"Unterminated JSX contents\\nsrc/App.tsx:4:7"}\n');

    expect(errors).toEqual([
      "Runtime error:\nError: boom\n    at App (src/App.tsx:2:9)",
      "Build error:\nUnterminated JSX contents\nsrc/App.tsx:4:7",
    ]);
  });

  it("passes on each element the owner picks in the page, as Riffbook's Vite plugin prints it", async () => {
    const { settle, named, picks, errors } = start({ installed: true });
    await settle();
    const pick = {
      loc: "src/App.tsx:12:7",
      selector: "main > button.water",
      html: "<button>Water</button>",
      bounds: { x: 10, y: 20, width: 120, height: 32 },
    };
    named("vite").print(`riffbook:pick ${JSON.stringify(pick)}\n`);
    named("vite").print(`riffbook:pick ${JSON.stringify({ ...pick, loc: null })}\n`);

    expect(picks).toEqual([pick, { ...pick, loc: null }]);
    expect(errors).toEqual([]);
  });

  it("drops a pick line that is not a pick, and keeps a picked element's HTML, source and selector short", async () => {
    const { settle, named, picks } = start({ installed: true });
    await settle();
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    const vite = named("vite");
    vite.print("riffbook:pick not json\n");
    vite.print(
      'riffbook:pick {"loc":7,"selector":"a","html":"","bounds":{"x":0,"y":0,"width":1,"height":1}}\n',
    );
    vite.print(
      `riffbook:pick ${JSON.stringify({ loc: null, selector: "a", html: "", bounds: { ...bounds, x: "0" } })}\n`,
    );
    vite.print(
      `riffbook:pick ${JSON.stringify({ loc: null, selector: "a", html: "x".repeat(9_000), bounds })}\n`,
    );
    const long = "y".repeat(9_000);
    vite.print(`riffbook:pick ${JSON.stringify({ loc: long, selector: long, html: "", bounds })}\n`);

    expect(picks).toHaveLength(2);
    expect(picks[0]!.html).toHaveLength(2_001);
    expect(picks[1]!.loc).toHaveLength(501);
    expect(picks[1]!.selector).toHaveLength(501);
  });

  it("checks the prototype's TypeScript again after each change in its folder, and hands the Job its errors", async () => {
    const { settle, checks, change, watching, errors } = start({ installed: true });
    await settle();
    expect(watching.map((w) => w.folder)).toEqual([FOLDER]);
    checks()[0]!.exit(0);

    change("src/App.tsx");
    expect(checks()).toHaveLength(2);
    // What TypeScript 7 prints for `const n: number = "x";` and one more, read from a real run.
    checks()[1]!.print(TSC_ERRORS);
    checks()[1]!.exit(1);

    expect(errors).toEqual([`TypeScript reports:\n${TSC_ERRORS.trim()}`]);
  });

  it("reads TypeScript's coloured output too, without its colours or its count of errors", async () => {
    const { settle, checks, errors } = start({ installed: true });
    await settle();
    // Real `tsc --pretty` output from TypeScript 7, ANSI codes and all.
    checks()[0]!.print(
      "\x1b[96msrc/App.tsx\x1b[0m:\x1b[93m2\x1b[0m:\x1b[93m7\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.\n\n" +
        '\x1b[7m2\x1b[0m const n: number = "x";\n\x1b[7m \x1b[0m \x1b[91m      ~\x1b[0m\n\n\n' +
        "Found 1 error in src/App.tsx\x1b[90m:2\x1b[0m\n\n",
    );
    checks()[0]!.exit(1);

    expect(errors).toEqual([
      "TypeScript reports:\nsrc/App.tsx:2:7 - error TS2322: Type 'string' is not assignable to type 'number'.\n" +
        '2 const n: number = "x";\n        ~',
    ]);
  });

  it("checks once more for changes made during a check, and never for node_modules or .git", async () => {
    const { settle, checks, change } = start({ installed: true });
    await settle();
    change("src/App.tsx");
    change("src/main.tsx");
    change(null);
    expect(checks()).toHaveLength(1);
    checks()[0]!.exit(0);
    expect(checks()).toHaveLength(2);
    checks()[1]!.exit(0);

    change("node_modules/.vite/deps/_metadata.json");
    change(".git/index");
    expect(checks()).toHaveLength(2);
  });

  it("tells the Job of the same errors only once, until a clean check", async () => {
    const { settle, checks, change, errors } = start({ installed: true });
    await settle();
    const check = (output: string) => {
      const tsc = checks().at(-1)!;
      tsc.print(output);
      tsc.exit(output ? 1 : 0);
      change("src/App.tsx");
    };
    check(TSC_ERRORS);
    check(TSC_ERRORS);
    check("");
    check(TSC_ERRORS);

    expect(errors).toEqual([
      `TypeScript reports:\n${TSC_ERRORS.trim()}`,
      `TypeScript reports:\n${TSC_ERRORS.trim()}`,
    ]);
  });

  it("tells the Job when a TypeScript check fails having printed nothing, or never starts", async () => {
    const { settle, checks, change, errors } = start({ installed: true });
    await settle();
    checks()[0]!.exit(127);
    change("src/App.tsx");
    // The real sandbox exits a command it could not spawn (its `node` gone since, say) with no code.
    checks()[1]!.exit(null);

    expect(errors).toEqual([
      "TypeScript could not check the prototype (exit code 127).",
      "TypeScript could not check the prototype (exit code null).",
    ]);
  });

  it("tells the Job when the sandbox cannot start a later check, and checks again on the next change", async () => {
    const packages: Packages = { installed: true };
    const { settle, checks, change, errors } = start(packages);
    await settle();
    checks()[0]!.exit(0);

    // The real sandbox throws when it cannot make a command's temp folder, here from the watch.
    packages.cannotSandbox = "ENOENT: no such file or directory, mkdtemp '/tmp/claude/srt-XXXXXX'";
    expect(() => change("src/App.tsx")).not.toThrow();
    packages.cannotSandbox = undefined;
    change("src/App.tsx");

    expect(errors).toEqual([
      "TypeScript could not check the prototype:\nENOENT: no such file or directory, mkdtemp '/tmp/claude/srt-XXXXXX'",
    ]);
    expect(checks()).toHaveLength(2);
  });

  it("tells the Job when the dev server stops on its own, with what it printed last", async () => {
    const { settle, named, errors } = start({ installed: true });
    await settle();
    const vite = named("vite");
    vite.print("failed to load config from vite.config.ts\n");
    vite.exit(1);

    expect(errors).toEqual([
      "The prototype's dev server stopped (exit code 1):\nfailed to load config from vite.config.ts",
    ]);
  });

  it("stop kills Vite and the TypeScript check, stops watching and makes no more calls", async () => {
    const { settle, named, errors, ready, server, watching, change, checks } = start({
      installed: true,
      port: 50123,
    });
    await settle();
    const vite = named("vite");
    server.stop();
    vite.print("  ➜  Local:   http://127.0.0.1:50123/\n");
    vite.print('riffbook:error {"kind":"runtime","message":"late"}\n');
    named("tsc").print(TSC_ERRORS);
    change("src/App.tsx");

    expect([vite.killed, named("tsc").killed]).toEqual([true, true]);
    expect(watching.map((w) => w.closed)).toEqual([true]);
    expect(checks()).toHaveLength(1);
    expect(ready).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("stopped during the install, kills it and starts no dev server", async () => {
    const { settle, started, server } = start({ installed: false });
    await settle();
    server.stop();
    started[0]!.exit(0);
    await settle();

    expect(started[0]!.killed).toBe(true);
    expect(started).toHaveLength(1);
  });
});
