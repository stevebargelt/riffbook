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
  work: { questions: { asked: [], queued: [] }, activity: [], decisions: [], interviewer: null },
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
    // The Interviewer, then the Conductor.
    expect(sdk.queries).toHaveLength(2);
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
    expect(Object.keys(query.tools)).toEqual(["ask", "drop", "course", "reply"]);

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
    expect(lastViewModel().work.activity[0]!.text).toBe("Notes");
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

    // Only the Conductor started: it loads no plugins.
    expect(sdk.queries).toHaveLength(1);
    expect(sdk.queries[0]!.options.plugins).toEqual([]);
    expect(lastViewModel().interview.notice).toContain("the mattpocock-skills plugin is not installed");
  });

  it("the agent host starts the Conductor beside the Interviewer, told the Discovery Playbook, with only its routing tools", async () => {
    const sdk = standInAgentSdk();
    const { typeTurn, lastViewModel } = runAgentHost(sdk, { HOME: ownerHome(), SHELL: "/nonexistent/shell" });
    typeTurn("A tiny plant-watering app");
    const conductor = sdk.queries[1]!;

    const { options } = conductor;
    expect(options.systemPrompt).toEqual(expect.stringContaining("You are the Conductor"));
    expect(options.plugins).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(options.allowedTools).toEqual([
      "mcp__riff__start_job",
      "mcp__riff__stop_job",
      "mcp__riff__switch_interviewer",
      "mcp__riff__pin",
      "mcp__riff__unpin",
    ]);
    expect(Object.keys(conductor.tools)).toEqual([
      "start_job",
      "stop_job",
      "switch_interviewer",
      "pin",
      "unpin",
    ]);
    expect(await conductor.nextInput()).toMatchObject({
      message: { content: expect.stringContaining("The Discovery Playbook.") },
    });
    expect(await conductor.nextInput()).toMatchObject({
      message: { content: expect.stringContaining("The owner's turn: A tiny plant-watering app") },
    });

    const started = await conductor.tools.start_job!({
      skill: "mattpocock-skills:research",
      purpose: "research: soil moisture sensors",
      by_owner: false,
    });
    expect(started).toEqual({ content: [{ type: "text", text: "done" }] });
    expect(sdk.queries).toHaveLength(3);
    const twin = await conductor.tools.start_job!({
      skill: "mattpocock-skills:research",
      purpose: "Research: soil moisture sensors.",
      by_owner: false,
    });
    expect(twin).toMatchObject({ isError: true });

    expect(await conductor.tools.pin!({ skill: null, line: "" })).toEqual({
      content: [{ type: "text", text: "done" }],
    });
    await settle();
    expect(lastViewModel().work.decisions.map((d) => d.text)).toEqual(["Pin the Interviewer: grilling"]);
    expect(lastViewModel().work.activity.map((job) => [job.role, job.purpose])).toEqual([
      ["interviewer", "interview the owner"],
      ["conductor", "choose the Interviewer and start and stop Jobs"],
      ["background", "research: soil moisture sensors"],
    ]);

    // A Job's course tool reaches Activity; the owner's overrides reach Decisions.
    expect(await sdk.queries[2]!.tools.course!({ why: "outdoor sensors only" })).toEqual({
      content: [{ type: "text", text: "noted" }],
    });
    expect(
      await conductor.tools.stop_job!({ purpose: "research: soil moisture sensors", by_owner: true }),
    ).toEqual({ content: [{ type: "text", text: "done" }] });
    expect(await conductor.tools.unpin!({})).toEqual({ content: [{ type: "text", text: "done" }] });
    expect(
      await conductor.tools.switch_interviewer!({
        skill: "stevieb-kit:wayfinder",
        line: "Let's map it out.",
        by_owner: true,
      }),
    ).toEqual({ content: [{ type: "text", text: "done" }] });
    expect(sdk.queries).toHaveLength(4);
    await settle();
    const { decisions, activity } = lastViewModel().work;
    expect(decisions.map((d) => d.text)).toEqual([
      "Pin the Interviewer: grilling",
      "Stop research: research: soil moisture sensors",
      "Release the pin on grilling",
      "Interviewer: wayfinder",
    ]);
    expect(activity[2]!.events).toEqual([
      "Started",
      "Changed course: outdoor sensors only",
      "Stopped at the owner's word",
    ]);
    expect(activity.map((job) => [job.skill, job.status])).toEqual([
      ["mattpocock-skills:grilling", "stopped"],
      [null, "running"],
      ["mattpocock-skills:research", "stopped"],
      ["stevieb-kit:wayfinder", "running"],
    ]);
  });
});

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
function runAgentHost(sdk: ReturnType<typeof standInAgentSdk>, env: Record<string, string>) {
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
      },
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
