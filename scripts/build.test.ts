// The Electron wiring no unit test can run: these read what is registered instead.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionWindowOptions } from "../src/main/window-options";
import { ENGINE_PORT, RENDERER_PORT } from "../src/shared/ports";
// @ts-expect-error: a plain .mjs script with no types
import { build } from "./build.mjs";

const root = path.resolve(__dirname, "..");
let outdir: string;

beforeAll(async () => {
  outdir = await build(mkdtempSync(path.join(tmpdir(), "riffbook-build-")));
}, 30_000);

afterAll(() => rmSync(outdir, { recursive: true, force: true }));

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
    const hostPosts: unknown[][] = [];
    const pagePosts: unknown[][] = [];
    const loadHandlers: Array<() => void> = [];
    let channels = 0;
    const electron = {
      app: { whenReady: () => Promise.resolve(), on: () => {} },
      utilityProcess: {
        fork: () => ({
          on: () => {},
          postMessage: (...args: unknown[]) => hostPosts.push(args),
          kill: () => {},
        }),
      },
      MessageChannelMain: class {
        port1 = `host-end-${++channels}`;
        port2 = `page-end-${channels}`;
      },
      BrowserWindow: class {
        static getAllWindows = () => [];
        webContents = {
          on: (event: string, handler: () => void) =>
            event === "did-finish-load" && loadHandlers.push(handler),
          postMessage: (...args: unknown[]) => pagePosts.push(args),
        };
        loadFile = () => Promise.resolve();
      },
    };

    runBundle("main.js", electron, { process: { platform: "darwin" }, console });
    await Promise.resolve();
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
    let onParentMessage: ((event: { data: unknown; ports: unknown[] }) => void) | undefined;
    const parentPort = { on: (_: string, handler: typeof onParentMessage) => (onParentMessage = handler) };
    const sent: unknown[] = [];
    let started = false;
    const port = {
      postMessage: (message: unknown) => sent.push(message),
      on: () => {},
      start: () => (started = true),
    };
    runBundle("agent-host.js", {}, { process: { parentPort } });

    onParentMessage!({ data: { type: "something-else" }, ports: [port] });
    expect(started).toBe(false);
    onParentMessage!({ data: { type: RENDERER_PORT }, ports: [port] });

    expect(started).toBe(true);
    expect(sent).toEqual([{ type: "view-model", viewModel: { interview: { entries: [] } } }]);
  });
});
