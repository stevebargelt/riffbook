// The Electron wiring no unit test can run: these read what is registered instead.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionWindowOptions } from "../src/main/window-options";
import type { ViewModel } from "../src/engine/view-model";
import { ENGINE_PORT, RENDERER_PORT } from "../src/shared/ports";
// @ts-expect-error: a plain .mjs script with no types
import { build } from "./build.mjs";

const root = path.resolve(__dirname, "..");
const emptyViewModel = {
  interview: { entries: [], notice: null },
  work: { questions: { asked: [], queued: [] }, activity: "" },
};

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
function runBundle(
  file: string,
  electron: unknown,
  globals: Record<string, unknown> = {},
  standIns: Record<string, unknown> = {},
): void {
  const realRequire = createRequire(path.join(root, "package.json"));
  const code = readFileSync(path.join(outdir, file), "utf8");
  const modules: Record<string, unknown> = { electron, ...standIns };
  runInNewContext(code, {
    require: (id: string) => (id in modules ? modules[id] : realRequire(id)),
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
    runBundle("agent-host.js", {}, { process: { parentPort, env: {} } });

    onParentMessage!({ data: { type: "something-else" }, ports: [port] });
    expect(started).toBe(false);
    onParentMessage!({ data: { type: RENDERER_PORT }, ports: [port] });

    expect(started).toBe(true);
    expect(sent).toEqual([{ type: "view-model", viewModel: emptyViewModel }]);
  });

  it("the agent host starts the Interviewer as an Agent SDK query on the owner's login, and its ask tool fills the queue", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome();
    const { typeTurn, lastViewModel } = runAgentHost(sdk, {
      HOME: home,
      ANTHROPIC_API_KEY: "sk-ant-not-the-owners-login",
      ANTHROPIC_AUTH_TOKEN: "token",
      ANTHROPIC_PROFILE: "work",
      SHELL: "/nonexistent/shell",
      PATH: "/usr/bin:/bin",
    });

    typeTurn("A tiny plant-watering app");
    const query = sdk.queries[0]!;
    expect(sdk.queries).toHaveLength(1);
    expect(await query.nextInput()).toMatchObject({
      type: "user",
      message: { role: "user", content: "/mattpocock-skills:grilling A tiny plant-watering app" },
    });
    const { options } = query;
    expect(options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(options.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(options.env).not.toHaveProperty("ANTHROPIC_PROFILE");
    expect(options.env).toMatchObject({ PATH: "/usr/bin:/bin" });
    expect(options.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" });
    expect((options.systemPrompt as { append: string }).append).toContain("mcp__riff__ask");
    expect(options.includePartialMessages).toBe(true);
    expect(options.allowedTools).toEqual(
      expect.arrayContaining(["mcp__riff__ask", "mcp__riff__drop", "mcp__riff__reply"]),
    );
    expect(options.settingSources).toEqual([]);
    expect(options.cwd).toBe(home);
    expect(options.plugins).toEqual([
      { type: "local", path: "/plugins/stevieb-kit/0.4.0" },
      { type: "local", path: "/plugins/mattpocock-skills/2.1.0" },
      { type: "local", path: "/plugins/pstack/1.0.0" },
    ]);
    expect(Object.keys(query.tools)).toEqual(["ask", "drop", "reply"]);

    const asked = await query.tools.ask!({
      spoken: "Who waters the plants now? I'd guess you.",
      tag: "blocking",
      recommended: "Me",
      long_form: "Decides whether it is a shared app.",
    });

    expect(asked).toEqual({ content: [{ type: "text", text: "queued as q1" }] });
    expect(lastViewModel().work.questions.asked).toEqual([
      {
        id: "q1",
        spoken: "Who waters the plants now? I'd guess you.",
        tag: "blocking",
        recommended: "Me",
        longForm: "Decides whether it is a shared app.",
      },
    ]);
    expect(await query.tools.drop!({ id: "q9", reason: "stale" })).toMatchObject({ isError: true });

    query.emit({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Notes" } },
    });
    await settle();
    expect(lastViewModel().work.activity).toBe("Notes");
  });

  it("the agent host tells the owner to run `claude auth login` when the Agent SDK finds no login", async () => {
    const sdk = standInAgentSdk();
    const { typeTurn, lastViewModel } = runAgentHost(sdk, { HOME: ownerHome(), SHELL: "/nonexistent/shell" });
    typeTurn("hi");

    sdk.queries[0]!.emit({
      type: "assistant",
      error: "authentication_failed",
      parent_tool_use_id: null,
      message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
    });
    await settle();

    expect(lastViewModel().interview.notice).toContain("claude auth login");
    expect(sdk.queries[0]!.closed).toBe(true);
  });

  it("the agent host tells the owner why the Interviewer stopped when a turn ends on any other error", async () => {
    const sdk = standInAgentSdk();
    const { typeTurn, lastViewModel } = runAgentHost(sdk, { HOME: ownerHome(), SHELL: "/nonexistent/shell" });
    typeTurn("hi");

    sdk.queries[0]!.emit({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "API Error: Rate limit reached",
      permission_denials: [],
      parent_tool_use_id: null,
    });
    await settle();

    expect(lastViewModel().interview.notice).toBe(
      "The Interviewer stopped: API Error: Rate limit reached. Send a turn to start it again.",
    );
    expect(sdk.queries[0]!.closed).toBe(true);
  });

  it("the agent host names the missing plugin instead of starting an Interviewer whose Skill is not installed", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome({ "pstack@stevieb": [{ installPath: "/plugins/pstack/1.0.0" }] });
    const { typeTurn, lastViewModel } = runAgentHost(sdk, { HOME: home, SHELL: "/nonexistent/shell" });
    typeTurn("hi");
    await settle();

    expect(sdk.queries).toHaveLength(0);
    expect(lastViewModel().interview.notice).toContain("the mattpocock-skills plugin is not installed");
  });

  it("the agent host gives Jobs the PATH of the owner's interactive login shell, whatever else it prints", async () => {
    const sdk = standInAgentSdk();
    const shell = path.join(ownerHome(), "fake-zsh");
    // Stands in for the owner's shell: greets, then sets the PATH their startup files would.
    writeFileSync(
      shell,
      '#!/bin/sh\n[ "$1" = -ilc ] || exit 1\necho "Welcome back"\nPATH=/opt/homebrew/bin:/usr/bin:/bin; export PATH\nexec /bin/sh -c "$2"\n',
      { mode: 0o755 },
    );
    const { typeTurn } = runAgentHost(sdk, { HOME: ownerHome(), SHELL: shell, PATH: "/usr/bin:/bin" });

    typeTurn("hi");

    expect(sdk.queries[0]!.options.env).toMatchObject({ PATH: "/opt/homebrew/bin:/usr/bin:/bin" });
  });

  it("the packaged agent host runs the claude binary unpacked beside app.asar, not the one inside it", () => {
    const sdk = standInAgentSdk();
    const resources = packagedResources();
    const { typeTurn } = runAgentHost(
      sdk,
      { HOME: ownerHome(), SHELL: "/nonexistent/shell" },
      {
        filename: path.join(resources, "app.asar", "dist", "agent-host.js"),
        platform: "darwin",
        arch: "arm64",
      },
    );

    typeTurn("hi");

    expect(sdk.queries[0]!.options.pathToClaudeCodeExecutable).toBe(
      path.join(
        resources,
        "app.asar.unpacked",
        "node_modules",
        "@anthropic-ai",
        "claude-agent-sdk-darwin-arm64",
        "claude",
      ),
    );
  });

  it("the agent host leaves the claude binary for the Agent SDK to find when it is not packaged", () => {
    const sdk = standInAgentSdk();
    // Run from the repository's dist/, as `pnpm start` does, where the real SDK is installed.
    const { typeTurn } = runAgentHost(
      sdk,
      { HOME: ownerHome(), SHELL: "/nonexistent/shell" },
      { filename: path.join(root, "dist", "agent-host.js"), platform: process.platform, arch: process.arch },
    );

    typeTurn("hi");

    expect(sdk.queries[0]!.options).not.toHaveProperty("pathToClaudeCodeExecutable");
  });
});

describe("packaging the Mac app", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

  it("builds the bundles first, then an arm64 Riffbook.app from them", () => {
    expect(pkg.scripts.package).toBe("pnpm build && electron-builder --mac --arm64 --publish never");
    expect(pkg.build.productName).toBe("Riffbook");
    expect(pkg.build.files).toContain("dist/**/*");
    expect(pkg.build.mac.target).toEqual([{ target: "dir", arch: ["arm64"] }]);
  });

  it("signs the app ad hoc, without the hardened runtime an ad-hoc signature cannot launch with", () => {
    expect(pkg.build.mac).toMatchObject({ identity: "-", hardenedRuntime: false });
  });

  it("unpacks the Agent SDK and its darwin-arm64 claude binary from app.asar, and keeps the SDK out of the bundles", () => {
    expect(pkg.build.asar).toBe(true);
    expect(pkg.build.asarUnpack).toEqual([
      "node_modules/@anthropic-ai/claude-agent-sdk/**",
      "node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**",
    ]);
    const agentHost = readFileSync(path.join(outdir, "agent-host.js"), "utf8");
    expect(agentHost).toContain('require("@anthropic-ai/claude-agent-sdk")');
  });
});

/**
 * The Resources folder of a packaged app as electron-builder lays it out: the SDK and its
 * darwin-arm64 binary inside app.asar (here a plain folder) and unpacked beside it.
 */
function packagedResources(): string {
  const resources = ownerHome();
  for (const archive of ["app.asar", "app.asar.unpacked"]) {
    const modules = path.join(resources, archive, "node_modules", "@anthropic-ai");
    mkdirSync(path.join(modules, "claude-agent-sdk"), { recursive: true });
    writeFileSync(
      path.join(modules, "claude-agent-sdk", "package.json"),
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        main: "sdk.mjs",
        exports: { ".": { default: "./sdk.mjs" } },
      }),
    );
    writeFileSync(path.join(modules, "claude-agent-sdk", "sdk.mjs"), "");
    mkdirSync(path.join(modules, "claude-agent-sdk-darwin-arm64"), { recursive: true });
    writeFileSync(
      path.join(modules, "claude-agent-sdk-darwin-arm64", "package.json"),
      JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk-darwin-arm64" }),
    );
    writeFileSync(path.join(modules, "claude-agent-sdk-darwin-arm64", "claude"), "");
  }
  return resources;
}

/** A home folder whose `~/.claude/plugins/installed_plugins.json` lists the given plugins. */
function ownerHome(
  plugins: Record<string, unknown> = {
    "stevieb-kit@stevieb": [{ installPath: "/plugins/stevieb-kit/0.4.0" }],
    "mattpocock-skills@claude-plugins-official": [{ installPath: "/plugins/mattpocock-skills/2.1.0" }],
    "pstack@stevieb": [{ installPath: "/plugins/pstack/1.0.0" }],
  },
): string {
  const home = mkdtempSync(path.join(tmpdir(), "riffbook-home-"));
  mkdirSync(path.join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(path.join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins }));
  homes.push(home);
  return home;
}
const homes: string[] = [];
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })));

/** Lets the agent host's message loop take what was emitted. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

type ToolHandler = (args: Record<string, unknown>) => Promise<unknown>;

/** Stands in for @anthropic-ai/claude-agent-sdk, recording each query and its tools. */
function standInAgentSdk() {
  const queries: Array<{
    options: Record<string, unknown>;
    tools: Record<string, ToolHandler>;
    nextInput(): Promise<unknown>;
    emit(message: unknown): void;
    closed: boolean;
  }> = [];
  const module = {
    // Records each tool's handler; unlike the real SDK it does not check arguments against the shape.
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) => ({ name, handler }),
    createSdkMcpServer: (server: { tools: Array<{ name: string; handler: ToolHandler }> }) => server,
    query({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) {
      const input = prompt[Symbol.asyncIterator]();
      const outbox: unknown[] = [];
      let wake: (() => void) | undefined;
      const servers = options.mcpServers as Record<
        string,
        { tools: Array<{ name: string; handler: ToolHandler }> }
      >;
      const record = {
        options,
        tools: Object.fromEntries(servers.riff!.tools.map((t) => [t.name, t.handler])),
        nextInput: async () => (await input.next()).value,
        emit(message: unknown) {
          outbox.push(message);
          wake?.();
        },
        closed: false,
      };
      queries.push(record);
      return {
        close: () => {
          record.closed = true;
        },
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (outbox.length) yield outbox.shift();
            await new Promise<void>((resolve) => (wake = resolve));
          }
        },
      };
    },
  };
  return { module, queries };
}

/** Runs the bundled agent host with a stand-in Agent SDK and links it to a fake renderer port. */
function runAgentHost(
  sdk: ReturnType<typeof standInAgentSdk>,
  env: Record<string, string>,
  where?: { filename: string; platform: string; arch: string },
) {
  let onParentMessage: ((event: { data: unknown; ports: unknown[] }) => void) | undefined;
  let onPortMessage: ((event: { data: unknown }) => void) | undefined;
  const sent: Array<{ viewModel: ViewModel }> = [];
  runBundle(
    "agent-host.js",
    {},
    {
      process: {
        parentPort: { on: (_: string, handler: typeof onParentMessage) => (onParentMessage = handler) },
        env,
        platform: where?.platform,
        arch: where?.arch,
      },
      // Where the bundle runs from; undefined (as in the other tests) finds no SDK to resolve.
      __filename: where?.filename,
      setTimeout,
      clearTimeout,
      queueMicrotask,
    },
    { "@anthropic-ai/claude-agent-sdk": sdk.module },
  );
  onParentMessage!({
    data: { type: RENDERER_PORT },
    ports: [
      {
        postMessage: (message: { viewModel: ViewModel }) => sent.push(message),
        on: (event: string, handler: typeof onPortMessage) => {
          if (event === "message") onPortMessage = handler;
        },
        start: () => {},
      },
    ],
  });
  return {
    typeTurn: (text: string) => onPortMessage!({ data: { type: "typed-turn", text } }),
    lastViewModel: () => sent.at(-1)!.viewModel,
  };
}
