// The Electron wiring no unit test can run: these read what is registered instead.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionWindowOptions } from "../src/main/window-options";
import { APP_DATA_ENV, CHOOSE_FOLDER, ENGINE_PORT, FOLDER_CHOSEN, RENDERER_PORT } from "../src/shared/ports";
// @ts-expect-error: a plain .mjs script with no types
import { build } from "./build.mjs";

const root = path.resolve(__dirname, "..");
let outdir: string;

beforeAll(async () => {
  outdir = await build(mkdtempSync(path.join(tmpdir(), "riffbook-build-")));
}, 30_000);

const temporary: string[] = [];
afterAll(() => {
  for (const dir of [outdir, ...temporary]) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

/** Waits until the promise callbacks already queued (a dialog's answer, say) have run. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the app's wiring", () => {
  it("starts Electron from the bundled main process", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.main).toBe("dist/main.js");
    expect(pkg.scripts.start).toContain("electron .");
  });

  it("builds every file the main process loads", () => {
    const main = readFileSync(path.join(outdir, "main.js"), "utf8");
    for (const file of ["agent-host.js", "preload.js"]) {
      expect(main).toContain(`"${file}"`);
      expect(existsSync(path.join(outdir, file))).toBe(true);
    }
    expect(main).toContain(`"renderer", "index.html"`);
    expect(existsSync(path.join(outdir, "renderer/index.html"))).toBe(true);
  });

  it("forks the Session engine into the agent host utilityProcess, not the main process", () => {
    const main = readFileSync(path.join(outdir, "main.js"), "utf8");
    const agentHost = readFileSync(path.join(outdir, "agent-host.js"), "utf8");
    expect(main).toContain("utilityProcess.fork");
    expect(main).not.toContain("createSessionEngine");
    expect(agentHost).toContain("createSessionEngine");
  });

  it("loads the renderer script and stylesheet the build writes", () => {
    const html = readFileSync(path.join(outdir, "renderer/index.html"), "utf8");
    expect(html).toContain('src="renderer.js"');
    expect(html).toContain('href="styles.css"');
    expect(existsSync(path.join(outdir, "renderer/renderer.js"))).toBe(true);
    expect(existsSync(path.join(outdir, "renderer/styles.css"))).toBe(true);
  });

  it("keeps the renderer away from the engine and Node: it bundles neither", () => {
    const renderer = readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8");
    expect(renderer).not.toContain("createSessionEngine");
    expect(renderer).not.toContain("require(");
  });

  it("gives the Session window no Node and an isolated, sandboxed preload", () => {
    const options = sessionWindowOptions("/app/preload.js");
    expect(options.webPreferences).toMatchObject({
      preload: "/app/preload.js",
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    });
  });
});

// Runs a bundled process against a stand-in `electron`, to read what it listens for and sends.
function runBundle(file: string, electron: unknown, globals: Record<string, unknown> = {}): void {
  const realRequire = createRequire(path.join(root, "package.json"));
  const code = readFileSync(path.join(outdir, file), "utf8");
  runInNewContext(code, {
    require: (id: string) => (id === "electron" ? electron : realRequire(id)),
    module: { exports: {} },
    exports: {},
    __dirname: outdir,
    ...globals,
  });
}

describe("handing the renderer's port from process to process", () => {
  it("the main process hands each page load a fresh channel, one end to the agent host and one to the preload", async () => {
    const { hostPosts, pagePosts, loadHandlers } = await runMain();
    loadHandlers.forEach((load) => load());
    loadHandlers.forEach((load) => load());

    expect(hostPosts).toEqual([
      [{ type: RENDERER_PORT }, ["host-end-1"]],
      [{ type: RENDERER_PORT }, ["host-end-2"]],
    ]);
    expect(pagePosts).toEqual([
      [ENGINE_PORT, null, ["page-end-1"]],
      [ENGINE_PORT, null, ["page-end-2"]],
    ]);
  });

  it("the preload passes the port it gets from the main process on to the page, under the name the renderer waits for", () => {
    const listeners = new Map<string, (event: { ports: unknown[] }) => void>();
    const pagePosts: unknown[][] = [];
    runBundle(
      "preload.js",
      { ipcRenderer: { on: (channel: string, handler: never) => listeners.set(channel, handler) } },
      { window: { postMessage: (...args: unknown[]) => pagePosts.push(args) } },
    );

    expect([...listeners.keys()]).toEqual([ENGINE_PORT]);
    listeners.get(ENGINE_PORT)!({ ports: ["page-end"] });
    expect(pagePosts).toEqual([[ENGINE_PORT, "*", ["page-end"]]]);
    expect(readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8")).toContain(`"${ENGINE_PORT}"`);
  });

  it("the agent host links the Session engine to a port the main process sends it", () => {
    const host = runAgentHost();
    const port = host.rendererPort();
    host.parentSends({ type: "something-else" }, [port]);
    expect(port.started).toBe(false);
    host.parentSends({ type: RENDERER_PORT }, [port]);

    expect(port.started).toBe(true);
    expect(port.sent).toEqual([
      { type: "view-model", viewModel: { screen: { kind: "projects", projects: [] } } },
    ]);
  });
});

describe("Projects and Sessions: app data and the folder dialog", () => {
  it("the main process tells the agent host to keep app data in Electron's userData folder", async () => {
    const { forks } = await runMain();

    expect(forks).toHaveLength(1);
    expect(forks[0]!.options).toMatchObject({ env: { [APP_DATA_ENV]: "/userData" } });
  });

  it("the agent host keeps Sessions where the main process says, so they outlive a restart", async () => {
    const appData = tempDir("riffbook-appdata-");
    const repo = tempDir("riffbook-repo-");
    const first = runAgentHost(appData);
    const port = first.rendererPort();
    first.parentSends({ type: RENDERER_PORT }, [port]);
    port.receive({ type: "add-folder" });
    first.parentSends({ type: FOLDER_CHOSEN, id: 1, path: repo });
    await settled();
    port.receive({ type: "new-session" });
    port.receive({ type: "typed-turn", text: "kept across restarts" });

    const again = runAgentHost(appData);
    const next = again.rendererPort();
    again.parentSends({ type: RENDERER_PORT }, [next]);
    next.receive({ type: "pick-project", path: repo });
    next.receive({ type: "open-session", id: "1" });

    const last = next.sent.at(-1) as {
      viewModel: { screen: { interview: { entries: { text: string }[] } } };
    };
    expect(last.viewModel.screen.interview.entries.map((e) => e.text)).toEqual(["kept across restarts"]);
  });

  it('the agent host asks the main process for a folder when the owner clicks "Add folder…"', () => {
    const host = runAgentHost();
    const port = host.rendererPort();
    host.parentSends({ type: RENDERER_PORT }, [port]);

    port.receive({ type: "add-folder" });

    expect(host.toParent).toEqual([{ type: CHOOSE_FOLDER, id: 1 }]);
  });

  it("the main process answers with the folder the owner picks in an open-directory dialog, or none if cancelled", async () => {
    const { forks, dialogs } = await runMain([
      { canceled: false, filePaths: ["/Volumes/work/side"] },
      { canceled: true, filePaths: [] },
    ]);
    const host = forks[0]!;

    host.emit("message", { type: CHOOSE_FOLDER, id: 1 });
    host.emit("message", { type: CHOOSE_FOLDER, id: 2 });
    await settled();

    expect(dialogs.map((options) => options.properties)).toEqual([["openDirectory"], ["openDirectory"]]);
    expect(host.posts).toEqual([
      [{ type: FOLDER_CHOSEN, id: 1, path: "/Volumes/work/side" }],
      [{ type: FOLDER_CHOSEN, id: 2, path: undefined }],
    ]);
  });

  it("the main process answers with no folder when the dialog fails, so the agent host is not left waiting", async () => {
    const { forks } = await runMain([new Error("no dialog")]);
    const host = forks[0]!;

    host.emit("message", { type: CHOOSE_FOLDER, id: 1 });
    await settled();

    expect(host.posts).toEqual([[{ type: FOLDER_CHOSEN, id: 1, path: undefined }]]);
  });
});

type FakeFork = {
  options: unknown;
  posts: unknown[][];
  emit(event: string, message: unknown): void;
};

/** Runs the bundled main process against a stand-in `electron`, through `app.whenReady`. */
async function runMain(dialogAnswers: Array<{ canceled: boolean; filePaths: string[] } | Error> = []) {
  const hostPosts: unknown[][] = [];
  const pagePosts: unknown[][] = [];
  const loadHandlers: Array<() => void> = [];
  const forks: FakeFork[] = [];
  const dialogs: Array<{ properties?: string[] }> = [];
  let channels = 0;
  const electron = {
    app: { whenReady: () => Promise.resolve(), on: () => {}, getPath: (name: string) => `/${name}` },
    dialog: {
      showOpenDialog: (options: { properties?: string[] }) => {
        dialogs.push(options);
        const answer = dialogAnswers.shift();
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
    utilityProcess: {
      fork: (_module: string, _args: string[], options: unknown) => {
        const handlers = new Map<string, (message: unknown) => void>();
        const fork: FakeFork & Record<string, unknown> = {
          options,
          posts: [],
          on: (event: string, handler: (message: unknown) => void) => handlers.set(event, handler),
          emit: (event, message) => handlers.get(event)?.(message),
          postMessage: (...args: unknown[]) => {
            fork.posts.push(args);
            hostPosts.push(args);
          },
          kill: () => {},
        };
        forks.push(fork);
        return fork;
      },
    },
    MessageChannelMain: class {
      port1 = `host-end-${++channels}`;
      port2 = `page-end-${channels}`;
    },
    BrowserWindow: class {
      static getAllWindows = () => [];
      static getFocusedWindow = () => null;
      webContents = {
        on: (event: string, handler: () => void) => event === "did-finish-load" && loadHandlers.push(handler),
        postMessage: (...args: unknown[]) => pagePosts.push(args),
      };
      loadFile = () => Promise.resolve();
    },
  };

  runBundle("main.js", electron, { process: { platform: "darwin", env: {} }, console });
  await Promise.resolve();
  return { hostPosts, pagePosts, loadHandlers, forks, dialogs };
}

/** Runs the bundled agent host with a stand-in parent port; app data goes to `appData`. */
function runAgentHost(appData = tempDir("riffbook-appdata-")) {
  const parentHandlers: Array<(event: { data: unknown; ports: unknown[] }) => void> = [];
  const toParent: unknown[] = [];
  const parentPort = {
    on: (_: string, handler: (event: { data: unknown; ports: unknown[] }) => void) =>
      parentHandlers.push(handler),
    postMessage: (message: unknown) => toParent.push(message),
  };
  runBundle(
    "agent-host.js",
    {},
    { process: { parentPort, env: { [APP_DATA_ENV]: appData } }, structuredClone },
  );

  return {
    toParent,
    parentSends: (data: unknown, ports: unknown[] = []) =>
      parentHandlers.forEach((handle) => handle({ data, ports })),
    rendererPort() {
      let onMessage: (event: { data: unknown }) => void = () => {};
      const port = {
        sent: [] as unknown[],
        started: false,
        postMessage: (message: unknown) => port.sent.push(message),
        on: (event: string, handler: typeof onMessage) => event === "message" && (onMessage = handler),
        start: () => (port.started = true),
        receive: (data: unknown) => onMessage({ data }),
      };
      return port;
    },
  };
}
