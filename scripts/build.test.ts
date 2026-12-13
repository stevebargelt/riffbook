// The Electron wiring no unit test can run: these read what is registered instead.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PATH_MARKER } from "../src/agent-host/job-setup";
import discovery from "../src/playbooks/discovery.json";
import { sessionWindowOptions } from "../src/main/window-options";
import { webViewOptions } from "../src/main/web-view";
import { PICK_MODE } from "../src/prototype-template/riffbook-plugin.js";
import type { ViewModel } from "../src/engine/view-model";
import {
  APP_DATA_ENV,
  BUILD_NOTICE,
  CHOOSE_FOLDER,
  DEV_URLS,
  ENGINE_PORT,
  FOLDER_CHOSEN,
  PROTOTYPE_ERROR,
  PROTOTYPE_PICK,
  PROTOTYPE_READY,
  PROTOTYPE_SCREENSHOT,
  PROTOTYPE_SCREENSHOT_TAKEN,
  PROTOTYPE_START,
  PROTOTYPE_STOP,
  RENDERER_PORT,
  SAVE_KEYS,
  SAVED_KEYS,
  WEB_VIEW,
} from "../src/shared/ports";
import { promised } from "../src/shared/promised";
import { build } from "./build.mjs";

const root = path.resolve(__dirname, "..");
/** The voice front as Riffbook opens: on the picker, so the mic is not live. */
const startingVoice = {
  settings: { holdMs: 1_500, eotThreshold: 0.7, keyterms: [] },
  mic: { muted: false, mode: "open", holding: false, live: false },
  hasDeepgramKey: false,
  hasAzureSpeechKey: false,
  keys: {
    deepgram: expect.objectContaining({ source: undefined, editable: true }) as unknown,
    azureSpeech: expect.objectContaining({ source: undefined, editable: true }) as unknown,
  },
  speech: { muted: false, speaking: false, paused: false, working: false },
  status: "",
};

// The temp folder as child processes report it: on macOS `tmpdir()` is under `/var`, a symlink to `/private/var`.
const temp = realpathSync(tmpdir());

let outdir: string;

beforeAll(async () => {
  outdir = await build(mkdtempSync(path.join(temp, "riffbook-build-")));
}, 30_000);

const temporary: string[] = [];
afterAll(() => {
  for (const dir of [outdir, ...temporary]) rmSync(dir, { recursive: true, force: true });
});

/** Writes `text` as home's `AGENTS.md`, in the home repo at `<home>/code/home`, and returns its path. */
function writeHomeAgents(home: string, text: string): string {
  const file = path.join(home, "code", "home", "AGENTS.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(temp, prefix));
  temporary.push(dir);
  return dir;
}

/** Waits until the promise callbacks already queued (a dialog's answer, say) have run. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the app's wiring", () => {
  it("starts Electron from the bundled main process", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      main: string;
      scripts: Record<string, string>;
    };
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

  it("pops Voice settings out in a dialog the width of the Interview pane, with every control inside it and a way to close it", () => {
    const html = readFileSync(path.join(outdir, "renderer/index.html"), "utf8");
    const css = readFileSync(path.join(outdir, "renderer/styles.css"), "utf8");
    const renderer = readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8");
    const dialog =
      /<dialog class="voice-settings" id="voice-settings"[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? "";
    for (const id of [
      "key-label",
      "deepgram-key",
      "azure-label",
      "azure-key",
      "azure-region",
      "hold",
      "threshold",
      "keyterms",
    ])
      expect(dialog).toContain(`id="${id}"`);
    expect(dialog.match(/<button type="submit">Save<\/button>/g)).toHaveLength(2);
    expect(dialog).toContain('id="voice-settings-close"');
    expect(html).toContain('id="voice-settings-open"');
    // As wide as the pane, less its margins, so nothing runs off its right edge.
    expect(css).toMatch(/\.voice-settings \{[^}]*width: calc\(var\(--interview-width\) - 24px\);/);
    // Inside it, a key's field shrinks to leave its Save room, rather than pushing Save past the edge.
    expect(css).toMatch(
      /\.voice-settings form\.setting \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/,
    );
    expect(css).toMatch(/\.voice-settings \.setting input \{[^}]*min-width: 0;/);
    // The opener shows this dialog as a modal (Esc closes it, and then does not hush), and × closes it.
    const dialogVar = /var (\w+) = byId\("voice-settings"\);/.exec(renderer)?.[1];
    expect(dialogVar).toBeDefined();
    expect(renderer).toContain(
      `byId("voice-settings-open").addEventListener("click", () => ${dialogVar}.showModal());`,
    );
    expect(renderer).toContain(
      `byId("voice-settings-close").addEventListener("click", () => ${dialogVar}.close());`,
    );
    expect(renderer).toContain(`event.key === "Escape" && !event.shiftKey && ${dialogVar}.open) return;`);
  });

  it("keeps every Work pane tab inside the Work pane, clear of the Web view, and moves the Web view with the layout", () => {
    const css = readFileSync(path.join(outdir, "renderer/styles.css"), "utf8");
    const renderer = readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8");
    // The tabs wrap onto a second row rather than run past the Work pane's edge under the prototype's page.
    expect(css).toMatch(/^\.work > \.tabs \{[^}]*flex-wrap: wrap;/m);
    // Each tab keeps its label on one line and its own width, so a row break falls between tabs.
    expect(css).toMatch(/^\.work > \.tabs button \{[^}]*flex: none;/m);
    expect(css).toMatch(/^\.work > \.tabs button \{[^}]*white-space: nowrap;/m);
    // The Web view is placed again whenever its pane or the Work pane beside it changes size, and on a window resize.
    const frameVar = /var (\w+) = byId\("web-frame"\);/.exec(renderer)?.[1];
    expect(frameVar).toBeDefined();
    const observer = new RegExp(`(\\w+)\\.observe\\(${frameVar}\\)`).exec(renderer)?.[1];
    expect(observer).toBeDefined();
    const workVar = /var (\w+) = document\.querySelector\("\.pane\.work"\)/.exec(renderer)?.[1];
    expect(workVar).toBeDefined();
    expect(renderer).toContain(`${observer}.observe(${workVar});`);
    expect(renderer).toContain('window.addEventListener("resize", placeWebView);');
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
    require: (id: string): unknown => (id in modules ? modules[id] : realRequire(id)),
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
      // The keys saved in Voice settings come first: there are none yet.
      [{ type: SAVED_KEYS, keys: {}, canSave: true }],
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
      { window: { postMessage: (...args: unknown[]) => pagePosts.push(args), addEventListener: () => {} } },
    );

    expect([...listeners.keys()]).toEqual([ENGINE_PORT]);
    listeners.get(ENGINE_PORT)!({ ports: ["page-end"] });
    expect(pagePosts).toEqual([[ENGINE_PORT, "*", ["page-end"]]]);
    expect(readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8")).toContain(`"${ENGINE_PORT}"`);
  });

  it("the preload passes the Web view's place and pick mode from its own page on to the main process, and nothing else", () => {
    const sent: unknown[][] = [];
    const windowListeners: Array<(event: { source: unknown; data: unknown }) => void> = [];
    const page = {
      postMessage: () => {},
      addEventListener: (event: string, handler: never) =>
        event === "message" && windowListeners.push(handler),
    };
    runBundle(
      "preload.js",
      { ipcRenderer: { on: () => {}, send: (...args: unknown[]) => sent.push(args) } },
      { window: page },
    );
    const [onMessage] = windowListeners;
    const bounds = { x: 600, y: 40, width: 680, height: 760 };

    onMessage!({
      source: page,
      data: { type: WEB_VIEW, url: "http://127.0.0.1:5199/", bounds, picking: true, extra: 1 },
    });
    onMessage!({ source: page, data: ENGINE_PORT });
    onMessage!({ source: page, data: { type: "typed-turn", text: "hi" } });
    // Another frame's message is not the page's.
    onMessage!({ source: {}, data: { type: WEB_VIEW, url: "https://evil.example/", bounds } });

    expect(sent).toEqual([[WEB_VIEW, { url: "http://127.0.0.1:5199/", bounds, picking: true }]]);
    expect(readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8")).toContain(`"${WEB_VIEW}"`);
  });

  it("the agent host links the Session engine to a port the main process sends it", () => {
    const host = runAgentHost();
    const port = host.rendererPort();
    host.parentSends({ type: "something-else" }, [port]);
    expect(port.started).toBe(false);
    host.parentSends({ type: RENDERER_PORT }, [port]);

    expect(port.started).toBe(true);
    expect(port.sent).toEqual([
      { type: "view-model", viewModel: { screen: { kind: "projects", projects: [] }, voice: startingVoice } },
    ]);
  });

  it("the agent host links a port that comes before the saved keys once they come", () => {
    const host = runAgentHost({ savedKeys: null });
    const port = host.rendererPort();
    host.parentSends({ type: RENDERER_PORT }, [port]);
    expect(port.started).toBe(false);

    host.parentSends({ type: SAVED_KEYS, keys: { DEEPGRAM_API_KEY: "dg-saved" }, canSave: true });

    expect(port.started).toBe(true);
    const first = port.sent[0] as { viewModel: ViewModel };
    expect(first.viewModel.voice.keys.deepgram).toMatchObject({ source: "saved", editable: true });
    expect(JSON.stringify(port.sent)).not.toContain("dg-saved");
  });

  it("the agent host lets no key be entered in Voice settings when the main process cannot encrypt one", () => {
    const host = runAgentHost({ savedKeys: null });
    const port = host.rendererPort();
    host.parentSends({ type: SAVED_KEYS, keys: {}, canSave: false });
    host.parentSends({ type: RENDERER_PORT }, [port]);

    port.receive({ type: "deepgram-key", key: "dg-secret" });

    expect(host.toParent).toEqual([]);
    const last = port.sent.at(-1) as { viewModel: ViewModel };
    expect(last.viewModel.voice.keys.deepgram).toMatchObject({ source: undefined, editable: false });
    expect(last.viewModel.voice.keys.deepgram.note).toMatch(/cannot encrypt/);
  });

  it("the agent host lets no key be entered when the saved keys do not say a key can be encrypted", () => {
    const host = runAgentHost({ savedKeys: null });
    const port = host.rendererPort();
    host.parentSends({ type: SAVED_KEYS, keys: {} });
    host.parentSends({ type: RENDERER_PORT }, [port]);

    port.receive({ type: "deepgram-key", key: "dg-secret" });

    expect(host.toParent).toEqual([]);
    const last = port.sent.at(-1) as { viewModel: ViewModel };
    expect(last.viewModel.voice.keys.deepgram.editable).toBe(false);
  });

  it("the agent host hands the Deepgram key the owner enters to the main process to save, and writes no key itself", () => {
    const appData = tempDir("riffbook-appdata-");
    const host = runAgentHost({ appData });
    const port = host.rendererPort();
    host.parentSends({ type: RENDERER_PORT }, [port]);

    port.receive({ type: "deepgram-key", key: "dg-secret" });

    expect(host.toParent).toEqual([{ type: SAVE_KEYS, keys: { DEEPGRAM_API_KEY: "dg-secret" } }]);
    expect(existsSync(path.join(appData, "keys.json"))).toBe(false);
    const last = port.sent.at(-1) as { viewModel: ViewModel };
    expect(last.viewModel.voice.hasDeepgramKey).toBe(true);
    expect(JSON.stringify(port.sent)).not.toContain("dg-secret");
  });

  it("the agent host shows a key as missing again when the main process answers that its save failed", () => {
    const host = runAgentHost();
    const port = host.rendererPort();
    host.parentSends({ type: RENDERER_PORT }, [port]);
    port.receive({ type: "deepgram-key", key: "dg-secret" });

    host.parentSends({ type: SAVED_KEYS, keys: {}, canSave: true });

    const last = port.sent.at(-1) as { viewModel: ViewModel };
    expect(last.viewModel.voice.hasDeepgramKey).toBe(false);
    expect(last.viewModel.voice.keys.deepgram).toMatchObject({ source: undefined, editable: true });
  });

  it("the agent host uses the keys in ~/.config/riffbook/.env over saved ones, the environment's over both, and hands Jobs none of them", async () => {
    const appData = tempDir("riffbook-appdata-");
    const home = ownerHome();
    mkdirSync(path.join(home, ".config", "riffbook"), { recursive: true });
    writeFileSync(
      path.join(home, ".config", "riffbook", ".env"),
      "DEEPGRAM_API_KEY=dg-file\nAZURE_SPEECH_KEY=az-file\nAZURE_SPEECH_REGION=westeurope\n",
    );
    const requests: string[] = [];
    const fetch = (url: string) =>
      promised(() => {
        requests.push(url);
        return { ok: true, status: 200, body: Readable.from([new Uint8Array([1, 0])]) };
      });
    const sdk = standInAgentSdk();
    const { typeTurn, port, host } = sessionHost(
      sdk,
      { HOME: home, SHELL: "/nonexistent/shell", DEEPGRAM_API_KEY: "dg-env" },
      undefined,
      {
        appData,
        fetch,
        savedKeys: { AZURE_SPEECH_KEY: "az-saved", AZURE_SPEECH_REGION: "eastus" },
      },
    );

    const last = port.sent.findLast((m) => (m as { type: string }).type === "view-model");
    const { keys } = (last as { viewModel: ViewModel }).viewModel.voice;
    expect(keys.deepgram).toEqual({ source: "environment", editable: false, note: "from the environment" });
    expect(keys.azureSpeech).toEqual({
      source: "env-file",
      editable: false,
      note: "from ~/.config/riffbook/.env",
    });
    // An overridden key typed in anyway is not saved.
    port.receive({ type: "azure-key", key: "az-typed", region: "westus" });
    expect(host.toParent.filter((m) => (m as { type: string }).type === SAVE_KEYS)).toEqual([]);

    typeTurn("A tiny plant-watering app");
    await sdk.queries[0]!.tools.ask!({
      spoken: "Who waters them?",
      tag: "useful",
      recommended: "Me",
      long_form: "",
    });
    await settle();

    expect(requests).toEqual(["https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1"]);
    expect(sdk.queries.length).toBeGreaterThan(0);
    for (const query of sdk.queries) {
      for (const name of ["DEEPGRAM_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"])
        expect(query.options.env).not.toHaveProperty(name);
      // A permission rule's `//` prefix makes its path absolute.
      expect(query.options.disallowedTools).toEqual(
        expect.arrayContaining([
          `Read(/${path.join(home, ".config", "riffbook")}/**)`,
          `Edit(/${path.join(home, ".config", "riffbook")}/**)`,
          `Write(/${path.join(home, ".config", "riffbook")}/**)`,
          `Read(/${appData}/**)`,
          `Edit(/${appData}/**)`,
          `Write(/${appData}/**)`,
        ]),
      );
    }
    expect(JSON.stringify(port.sent)).not.toMatch(/dg-env|az-file|az-saved/);
  });

  it("the agent host stores the Azure Speech key, speaks the Interviewer's questions through Azure and streams them to the renderer", async () => {
    const appData = tempDir("riffbook-appdata-");
    const requests: Array<{ url: string; body: string }> = [];
    const fetch = (url: string, init: { body: string }) =>
      promised(() => {
        requests.push({ url, body: init.body });
        return { ok: true, status: 200, body: Readable.from([new Uint8Array([1, 0, 2, 0])]) };
      });
    const sdk = standInAgentSdk();
    const { typeTurn, port, host } = sessionHost(
      sdk,
      { HOME: ownerHome(), SHELL: "/nonexistent/shell" },
      undefined,
      {
        appData,
        fetch,
      },
    );

    port.receive({ type: "azure-key", key: "az-secret", region: "westeurope" });
    expect(host.toParent).toContainEqual({
      type: SAVE_KEYS,
      keys: { AZURE_SPEECH_KEY: "az-secret", AZURE_SPEECH_REGION: "westeurope" },
    });

    typeTurn("A tiny plant-watering app");
    await sdk.queries[0]!.tools.ask!({
      spoken: "Who waters them?",
      tag: "useful",
      recommended: "Me",
      long_form: "",
    });
    await settle();

    expect(requests.map((r) => r.url)).toEqual([
      "https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1",
    ]);
    expect(requests[0]!.body).toContain("Who waters them?");
    const voice = port.sent.filter((m) => (m as { type: string }).type.startsWith("speech-"));
    expect(voice).toEqual([
      { type: "speech-audio", line: 1, pcm: expect.any(ArrayBuffer) as unknown },
      { type: "speech-end", line: 1 },
    ]);
    expect(JSON.stringify(port.sent)).not.toContain("az-secret");
  });

  it("ships the mic worklet beside the page that loads it", () => {
    const renderer = readFileSync(path.join(outdir, "renderer/renderer.js"), "utf8");
    const worklet = readFileSync(path.join(outdir, "renderer/mic-worklet.js"), "utf8");
    expect(renderer).toContain(`addModule("mic-worklet.js")`);
    expect(renderer).toContain(`"mic-frames"`);
    expect(worklet).toContain(`registerProcessor("mic-frames"`);
  });

  it("the agent host starts the Interviewer as an Agent SDK query on the owner's login, and its ask tool fills the queue", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome();
    const { typeTurn, lastViewModel } = sessionHost(sdk, {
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
      expect.arrayContaining([
        "mcp__riff__ask",
        "mcp__riff__drop",
        "mcp__riff__thinking",
        "mcp__riff__reply",
        "mcp__riff__spec",
        "mcp__riff__ticket",
      ]),
    );
    expect(options.settingSources).toEqual([]);
    expect(options.cwd).toBe(home);
    expect(options.plugins).toEqual([
      { type: "local", path: "/plugins/stevieb-kit/0.4.0" },
      { type: "local", path: "/plugins/mattpocock-skills/2.1.0" },
      { type: "local", path: "/plugins/pstack/1.0.0" },
    ]);
    expect(options.skills).toEqual(discovery.skills);
    expect(Object.keys(query.tools)).toEqual([
      "ask",
      "drop",
      "course",
      "spec",
      "ticket",
      "thinking",
      "reply",
    ]);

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

    // With no voice connected yet, each line is over at once: the next one shows straight after it.
    await query.tools.thinking!({});
    await query.tools.reply!({ spoken: "A reminder app, then." });
    expect(lastViewModel().interview.entries.map((e: { text: string }) => e.text)).toEqual([
      "A tiny plant-watering app",
      "Who waters the plants now? I'd guess you.",
      "A reminder app, then.",
    ]);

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
    const { typeTurn, lastViewModel } = sessionHost(sdk, { HOME: ownerHome(), SHELL: "/nonexistent/shell" });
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
    const { typeTurn, lastViewModel } = sessionHost(sdk, { HOME: ownerHome(), SHELL: "/nonexistent/shell" });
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
    const { typeTurn, lastViewModel } = sessionHost(sdk, { HOME: home, SHELL: "/nonexistent/shell" });
    typeTurn("hi");
    await settle();

    // Only the Conductor started: it loads no plugins.
    expect(sdk.queries).toHaveLength(1);
    expect(sdk.queries[0]!.options.plugins).toEqual([]);
    expect(lastViewModel().interview.notice).toContain("the mattpocock-skills plugin is not installed");
  });

  it("the agent host starts the Conductor beside the Interviewer, told the Discovery Playbook, with only its routing tools", async () => {
    const sdk = standInAgentSdk();
    const { typeTurn, lastViewModel } = sessionHost(sdk, { HOME: ownerHome(), SHELL: "/nonexistent/shell" });
    typeTurn("A tiny plant-watering app");
    const conductor = sdk.queries[1]!;

    const { options } = conductor;
    expect(options.systemPrompt).toEqual(expect.stringContaining("You are the Conductor"));
    expect(options.plugins).toEqual([]);
    expect(options.skills).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(options.allowedTools).toEqual([
      "mcp__riff__start_job",
      "mcp__riff__stop_job",
      "mcp__riff__switch_interviewer",
      "mcp__riff__pin",
      "mcp__riff__unpin",
      "mcp__riff__status",
      "mcp__riff__show_prototype",
      "mcp__riff__release_ticket",
      "mcp__riff__pull_in_main",
    ]);
    expect(Object.keys(conductor.tools)).toEqual([
      "start_job",
      "stop_job",
      "switch_interviewer",
      "pin",
      "unpin",
      "status",
      "show_prototype",
      "release_ticket",
      "pull_in_main",
    ]);
    expect(await conductor.nextInput()).toMatchObject({
      message: { content: expect.stringContaining("The Discovery Playbook.") as unknown },
    });
    expect(await conductor.nextInput()).toMatchObject({
      message: { content: expect.stringContaining("The owner's turn: A tiny plant-watering app") as unknown },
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
    // A background Job: the Playbook's Skills, and a done tool in place of reply.
    expect(sdk.queries[2]!.options.skills).toEqual(discovery.skills);
    expect(Object.keys(sdk.queries[2]!.tools)).toEqual(["ask", "drop", "course", "spec", "ticket", "done"]);
    expect(sdk.queries[2]!.options.allowedTools).toEqual(expect.arrayContaining(["mcp__riff__done"]));
    // Told when to call done, the owner's "finish it for now" among them, and nothing of prototypes (#110).
    expect(sdk.queries[2]!.options.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" });
    const researchPrompt = (sdk.queries[2]!.options.systemPrompt as { append: string }).append;
    expect(researchPrompt).toContain("call mcp__riff__done at once");
    expect(researchPrompt).not.toContain("mcp__riff__screenshot");

    expect(await conductor.tools.pin!({ skill: null, line: "" })).toEqual({
      content: [{ type: "text", text: "done" }],
    });
    await settle();
    expect(lastViewModel().work.decisions.map((d) => d.text)).toEqual(["Pin the Interviewer: grilling"]);
    expect(lastViewModel().work.activity.map((job) => [job.role, job.purpose])).toEqual([
      ["interviewer", "interview the owner"],
      ["conductor", "choose the Interviewer and start and stop Jobs"],
      // Named without its Skill's word, which every line naming it already says (#95).
      ["background", "soil moisture sensors"],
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
        skill: "mattpocock-skills:wayfinder",
        line: "Let's map it out.",
        by_owner: true,
      }),
    ).toEqual({ content: [{ type: "text", text: "done" }] });
    expect(sdk.queries).toHaveLength(4);
    await settle();
    const { decisions, activity } = lastViewModel().work;
    expect(decisions.map((d) => d.text)).toEqual([
      "Pin the Interviewer: grilling",
      "Stop research: soil moisture sensors",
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
      ["mattpocock-skills:wayfinder", "running"],
    ]);

    // A background Job's done tool is announced at the next gap; the status tool answers "How's it going?".
    await conductor.tools.start_job!({
      skill: "mattpocock-skills:research",
      purpose: "research: pots",
      by_owner: false,
    });
    expect(await sdk.queries[4]!.tools.done!({ spoken: "Terracotta dries fastest." })).toEqual({
      content: [{ type: "text", text: "announced at the next gap" }],
    });
    typeTurn("How's it going?");
    expect(await conductor.tools.status!({})).toEqual({ content: [{ type: "text", text: "done" }] });
    // The voice switch between prototypes and the voice release of a held Ticket reach the engine.
    expect(await conductor.tools.show_prototype!({ purpose: "the settings screen" })).toEqual({
      content: [
        { type: "text", text: 'No prototype for "the settings screen" is in the Web view. It has: none.' },
      ],
      isError: true,
    });
    expect(await conductor.tools.release_ticket!({ number: 9 })).toEqual({
      content: [{ type: "text", text: "Ticket #9 is not held. Held Tickets: none." }],
      isError: true,
    });
    await settle();
    const lines = lastViewModel()
      .interview.entries.filter((e) => e.speaker === "agent")
      .map((e) => e.text);
    expect(lines.slice(-2)).toEqual([
      'research finished "pots": Terracotta dries fastest.',
      'wayfinder is interviewing you. Nothing is running in the background. Finished: research for "pots".',
    ]);
  });

  it("the agent host makes a prototype Job's worktree in ~/code/worktrees with the owner's git, starts it from the prototype template, pushes its branch, then asks the main process for its dev server", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome();
    const bin = tempDir("riffbook-bin-");
    // Stands in for git: logs its arguments and folder, knows an earlier Session 4's branch on origin
    // (#78) but not this Session's, and makes the worktree folder.
    writeFileSync(
      path.join(bin, "git"),
      '#!/bin/sh\necho "$* in $PWD, GIT_TERMINAL_PROMPT=$GIT_TERMINAL_PROMPT" >> "$HOME/git.log"\n' +
        'case "$1 $2" in for-each-ref*) echo refs/remotes/origin/riffbook/4;; "rev-parse HEAD") echo 5eed;; rev-parse*) exit 1;; worktree*) mkdir -p "$6";; log*) echo "chore: later merge";; esac\n',
      { mode: 0o755 },
    );
    // Stands in for gh: one pull request merged into main.
    writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\ncase "$1 $2" in "pr list") echo '[{"number":8,"title":"feat: reminders","url":"https://github.com/owner/plants/pull/8","mergedAt":"2026-12-08T10:00:00Z"}]';; *) exit 1;; esac\n`,
      { mode: 0o755 },
    );
    // Stands in for the owner's login shell: only its PATH has git, as for an app opened from the Finder.
    const shell = path.join(tempDir("riffbook-shell-"), "zsh");
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf '%s%s%s' ${PATH_MARKER} "${bin}:/usr/bin:/bin" ${PATH_MARKER}\n`,
      {
        mode: 0o755,
      },
    );
    const { typeTurn, lastViewModel, host, port } = sessionHost(sdk, {
      HOME: home,
      SHELL: shell,
      PATH: "/usr/bin:/bin",
    });
    typeTurn("A tiny plant-watering app");
    const sessionId = lastViewModel().session.id;
    // Numbered past the earlier Session's branch the owner's git knows of, whatever the app data holds (#78).
    expect(sessionId).toBe("5");

    await sdk.queries[1]!.tools.start_job!({
      skill: "mattpocock-skills:prototype",
      purpose: "the watering screen",
      by_owner: false,
    });

    const project = path.join(home, "code", "plants");
    const worktree = path.join(home, "code", "worktrees", "plants", `riffbook-${sessionId}`);
    const logFile = path.join(home, "git.log");
    const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
    await vi.waitFor(() => expect(log()).toContain("rev-parse HEAD"), { timeout: 10_000 });
    expect(log()).toBe(
      // The new Session was numbered past every earlier Session's branch, here or on origin (#78).
      `for-each-ref --format=%(refname) refs/heads/riffbook/ refs/remotes/origin/riffbook/ in ${project}, GIT_TERMINAL_PROMPT=0\n` +
        `rev-parse --verify --quiet refs/heads/riffbook/${sessionId} in ${project}, GIT_TERMINAL_PROMPT=0\n` +
        // Started from main as it is on GitHub now (#37), with origin's Session branches, none of them this one's (#78).
        `fetch origin main +refs/heads/riffbook/*:refs/remotes/origin/riffbook/* in ${project}, GIT_TERMINAL_PROMPT=0\n` +
        `rev-parse --verify --quiet refs/remotes/origin/riffbook/${sessionId} in ${project}, GIT_TERMINAL_PROMPT=0\n` +
        `worktree add --no-track -b riffbook/${sessionId} ${worktree} origin/main in ${project}, GIT_TERMINAL_PROMPT=0\n` +
        `ls-tree --name-only HEAD -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `add -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `commit --no-verify -m chore: start the prototype from Riffbook's template -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `push --set-upstream origin riffbook/${sessionId} in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        // Where its Job has the branch: a pull in main tells it what came in since (#93).
        `rev-parse HEAD in ${worktree}, GIT_TERMINAL_PROMPT=0\n`,
    );
    // Started from the prototype template the build ships beside the agent host.
    const prototype = path.join(worktree, "prototypes", "the-watering-screen");
    for (const file of ["package.json", "vite.config.ts", "riffbook-plugin.js", "src/App.tsx", ".gitignore"])
      expect(existsSync(path.join(prototype, file)), file).toBe(true);
    expect(readFileSync(path.join(prototype, "vite.config.ts"), "utf8")).toContain(
      "plugins: [riffbook(), react()]",
    );

    // The prototype Job may write in its Session's prototype folder and nowhere else, and is told where it is.
    const builder = sdk.queries[2]!;
    const builderTools = builder.options.allowedTools as string[];
    expect(builderTools.filter((t) => /^(Edit|Write|Bash)/.test(t))).toEqual([
      `Edit(/${prototype}/**)`,
      `Write(/${prototype}/**)`,
    ]);
    // It alone has the screenshot tool.
    expect(builderTools).toContain("mcp__riff__screenshot");
    expect(Object.keys(builder.tools)).toContain("screenshot");
    expect(sdk.queries[0]!.options.allowedTools).not.toContain("mcp__riff__screenshot");
    expect(Object.keys(sdk.queries[0]!.tools)).not.toContain("screenshot");
    // Told when to call done: when the owner says to finish, and once its page shows what was asked (#110).
    const builderPrompt = (builder.options.systemPrompt as { append: string }).append;
    expect(builderPrompt).toContain("call mcp__riff__done at once");
    expect(builderPrompt).toContain("check with mcp__riff__screenshot, then call mcp__riff__done");
    expect(builder.options.additionalDirectories).toEqual([path.join(home, "code", "worktrees")]);
    // Its first turn is its Skill's with where to write: its folder, its worktree and its branch (#109).
    const told = await builder.nextInput();
    expect(told).toMatchObject({
      message: {
        content: expect.stringMatching(/^\/mattpocock-skills:prototype the watering screen\n/) as unknown,
      },
    });
    expect(told).toMatchObject({
      message: {
        content: expect.stringContaining(
          `\n\nRiffbook: write the prototype in ${prototype}, its own folder in the Session's worktree ${worktree}, on branch riffbook/${sessionId}`,
        ) as unknown,
      },
    });
    // With what has merged into main, read with the owner's gh (#37).
    expect(told).toMatchObject({
      message: {
        content: expect.stringContaining(
          "- #8 feat: reminders (https://github.com/owner/plants/pull/8)",
        ) as unknown,
      },
    });
    // The Interviewer only reads.
    const interviewerTools = sdk.queries[0]!.options.allowedTools as string[];
    expect(interviewerTools.filter((t) => /^(Edit|Write|Bash)/.test(t))).toEqual([]);
    expect(sdk.queries[0]!.options).not.toHaveProperty("additionalDirectories");

    // Then it asks the main process to run the prototype's dev server, with the owner's PATH.
    const starts = () => host.toParent.filter((m) => (m as { type: string }).type === PROTOTYPE_START);
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()).toEqual([
      { type: PROTOTYPE_START, id: 1, folder: prototype, PATH: `${bin}:/usr/bin:/bin` },
    ]);
    // Before the dev server answers, there is nothing to take a screenshot of.
    expect(await builder.tools.screenshot!({})).toEqual({
      content: [
        {
          type: "text",
          text: "No prototype is running in the Web view yet, so there is nothing to take a screenshot of.",
        },
      ],
      isError: true,
    });
    // Once the dev server answers, the Web view opens on it.
    expect(lastViewModel().web.prototypes).toEqual([]);
    host.parentSends({ type: PROTOTYPE_READY, id: 1, url: "http://127.0.0.1:50123/" });
    expect(lastViewModel().web.prototypes).toEqual([
      { purpose: "the watering screen", url: "http://127.0.0.1:50123/", shown: true },
    ]);
    // The Job's screenshot comes from the main process, which owns the Web view, as an image.
    const shots = () => host.toParent.filter((m) => (m as { type: string }).type === PROTOTYPE_SCREENSHOT);
    const shot = builder.tools.screenshot!({});
    await vi.waitFor(() => expect(shots()).toEqual([{ type: PROTOTYPE_SCREENSHOT, id: 1, shot: 1 }]));
    host.parentSends({ type: PROTOTYPE_SCREENSHOT_TAKEN, id: 1, shot: 1, png: "iVBORw0KGgo=" });
    expect(await shot).toEqual({ content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] });
    const refused = builder.tools.screenshot!({});
    await vi.waitFor(() => expect(shots()).toHaveLength(2));
    host.parentSends({
      type: PROTOTYPE_SCREENSHOT_TAKEN,
      id: 1,
      shot: 2,
      error: "the Web view is not showing this prototype now",
    });
    expect(await refused).toMatchObject({
      content: [
        {
          text: "Could not take a screenshot of the prototype: the Web view is not showing this prototype now",
        },
      ],
      isError: true,
    });
    // At the end of each of its turns, what it wrote is committed and pushed.
    writeFileSync(logFile, "");
    builder.emit({ type: "result", subtype: "success", is_error: false, result: "", permission_denials: [] });
    await vi.waitFor(() => expect(log()).toContain("push"), { timeout: 10_000 });
    expect(log()).toBe(
      `add --all -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `diff --cached --name-only -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `push --no-verify origin riffbook/${sessionId} in ${worktree}, GIT_TERMINAL_PROMPT=0\n`,
    );
    // Its errors go to the Job building it.
    host.parentSends({ type: PROTOTYPE_ERROR, id: 1, message: "Runtime error:\nError: boom" });
    expect(await builder.nextInput()).toMatchObject({
      message: { content: "Your prototype reports an error; fix it:\nRuntime error:\nError: boom" },
    });
    // In pick mode, an element the owner picks in it becomes the chip for their next turn.
    port.receive({ type: "set-picking", on: true });
    const element = {
      loc: "src/App.tsx:4:5",
      selector: "main",
      html: "<main>Water</main>",
      bounds: { x: 0, y: 0, width: 300, height: 200 },
    };
    host.parentSends({ type: PROTOTYPE_PICK, id: 1, element });
    expect(lastViewModel().interview.pointing).toEqual({
      picking: false,
      chip: { kind: "prototype", purpose: "the watering screen", ...element },
    });
    // "Pull in main": the Conductor's tool rebases the branch onto fresh main with the owner's git,
    // pushes it in place of the old one, and tells the Job the commits it brought in (#37, #77). It waits for the Job's turns to
    // end (the engine's tests show the waiting), so they end first here.
    writeFileSync(logFile, "");
    builder.emit({ type: "result", subtype: "success", is_error: false, result: "", permission_denials: [] });
    builder.emit({ type: "result", subtype: "success", is_error: false, result: "", permission_denials: [] });
    await vi.waitFor(() => expect(log().match(/^push /gm)).toHaveLength(2), { timeout: 10_000 });
    writeFileSync(logFile, "");
    expect(await sdk.queries[1]!.tools.pull_in_main!({})).toEqual({
      content: [{ type: "text", text: "done" }],
    });
    await vi.waitFor(() => expect(log()).toContain("rev-parse HEAD"), { timeout: 10_000 });
    expect(log()).toBe(
      `add --all -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `diff --cached --name-only -- prototypes/the-watering-screen in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `fetch origin main in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `log --format=%s 5eed..origin/main in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `rebase --no-verify --autostash origin/main in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `push --no-verify --force-with-lease origin riffbook/${sessionId} in ${worktree}, GIT_TERMINAL_PROMPT=0\n` +
        `rev-parse HEAD in ${worktree}, GIT_TERMINAL_PROMPT=0\n`,
    );
    expect(await builder.nextInput()).toMatchObject({
      message: {
        content: expect.stringContaining(
          "The commits it brought in, newest first:\n- chore: later merge\n",
        ) as unknown,
      },
    });
    // The owner stopping it stops its dev server.
    await sdk.queries[1]!.tools.stop_job!({ purpose: "the watering screen", by_owner: true });
    expect(host.toParent.filter((m) => (m as { type: string }).type === PROTOTYPE_STOP)).toEqual([
      { type: PROTOTYPE_STOP, id: 1 },
    ]);
  });

  it("the agent host tells a prototype Job when origin already has its branch from an earlier Session, and asks for no dev server (#78)", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome();
    const bin = tempDir("riffbook-bin-");
    // Stands in for git: no local branch, but origin has this Session's branch, pushed from another Mac.
    writeFileSync(
      path.join(bin, "git"),
      '#!/bin/sh\necho "$*" >> "$HOME/git.log"\n' +
        'case "$1 $4" in "rev-parse refs/remotes/"*) exit 0;; rev-parse*) exit 1;; worktree*) mkdir -p "$6";; esac\n',
      { mode: 0o755 },
    );
    const shell = path.join(tempDir("riffbook-shell-"), "zsh");
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf '%s%s%s' ${PATH_MARKER} "${bin}:/usr/bin:/bin" ${PATH_MARKER}\n`,
      {
        mode: 0o755,
      },
    );
    const { typeTurn, lastViewModel, host } = sessionHost(sdk, {
      HOME: home,
      SHELL: shell,
      PATH: "/usr/bin:/bin",
    });
    typeTurn("A tiny plant-watering app");
    const sessionId = lastViewModel().session.id;

    await sdk.queries[1]!.tools.start_job!({
      skill: "mattpocock-skills:prototype",
      purpose: "the watering screen",
      by_owner: false,
    });

    const builder = sdk.queries[2]!;
    // Its Job hears why in its first turn, so it can tell the owner to start a new Session, rather
    // than wait in silence or search for a folder (#109).
    const first = await builder.nextInput();
    expect(first).toMatchObject({
      message: {
        content: expect.stringMatching(/^\/mattpocock-skills:prototype the watering screen\n/) as unknown,
      },
    });
    expect(first).toMatchObject({
      message: {
        content: expect.stringContaining(
          `origin already has the branch riffbook/${sessionId}, from an earlier Session, so Riffbook leaves it alone: start a new Session for this prototype`,
        ) as unknown,
      },
    });
    const log = readFileSync(path.join(home, "git.log"), "utf8");
    expect(log).not.toMatch(/^worktree /m);
    expect(log).not.toMatch(/^push /m);
    expect(host.toParent.filter((m) => (m as { type: string }).type === PROTOTYPE_START)).toEqual([]);
  });

  it("the agent host asks for no dev server for a prototype Job stopped before its worktree is pushed", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome();
    const bin = tempDir("riffbook-bin-");
    // Stands in for git, slow to push, which it logs once done.
    writeFileSync(
      path.join(bin, "git"),
      '#!/bin/sh\ncase "$1" in rev-parse) exit 1;; worktree) mkdir -p "$6";; push) sleep 0.3; echo pushed >> "$HOME/git.log";; esac\n',
      { mode: 0o755 },
    );
    const shell = path.join(tempDir("riffbook-shell-"), "zsh");
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf '%s%s%s' ${PATH_MARKER} "${bin}:/usr/bin:/bin" ${PATH_MARKER}\n`,
      {
        mode: 0o755,
      },
    );
    const { typeTurn, host } = sessionHost(sdk, { HOME: home, SHELL: shell, PATH: "/usr/bin:/bin" });
    typeTurn("A tiny plant-watering app");

    await sdk.queries[1]!.tools.start_job!({
      skill: "mattpocock-skills:prototype",
      purpose: "the watering screen",
      by_owner: false,
    });
    await sdk.queries[1]!.tools.stop_job!({ purpose: "the watering screen", by_owner: true });
    await vi.waitFor(() => expect(existsSync(path.join(home, "git.log"))).toBe(true), { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(host.toParent.filter((m) => (m as { type: string }).type === PROTOTYPE_START)).toEqual([]);
  });

  it("the agent host gives Jobs the PATH of the owner's interactive login shell, whatever else it prints", () => {
    const sdk = standInAgentSdk();
    const shell = path.join(ownerHome(), "fake-zsh");
    // Stands in for the owner's shell: greets, then sets the PATH their startup files would.
    writeFileSync(
      shell,
      '#!/bin/sh\n[ "$1" = -ilc ] || exit 1\necho "Welcome back"\nPATH=/opt/homebrew/bin:/usr/bin:/bin; export PATH\nexec /bin/sh -c "$2"\n',
      { mode: 0o755 },
    );
    const { typeTurn } = sessionHost(sdk, { HOME: ownerHome(), SHELL: shell, PATH: "/usr/bin:/bin" });

    typeTurn("hi");

    expect(sdk.queries[0]!.options.env).toMatchObject({ PATH: "/opt/homebrew/bin:/usr/bin:/bin" });
  });

  it("the agent host still starts the Job, on its own PATH, when the owner's shell hangs ignoring SIGTERM", () => {
    const sdk = standInAgentSdk();
    const shell = path.join(ownerHome(), "stuck-zsh");
    // Stands in for an interactive shell stuck in a startup file: it ignores SIGTERM, as one does.
    writeFileSync(shell, "#!/bin/sh\ntrap '' TERM\nwhile :; do :; done\n", { mode: 0o755 });
    const { typeTurn } = sessionHost(sdk, { HOME: ownerHome(), SHELL: shell, PATH: "/usr/bin:/bin" });

    typeTurn("hi");

    expect(sdk.queries[0]!.options.env).toMatchObject({ PATH: "/usr/bin:/bin" });
  }, 30_000);

  it("the packaged agent host runs the claude binary unpacked beside app.asar, not the one inside it", () => {
    const sdk = standInAgentSdk();
    const resources = packagedResources();
    const { typeTurn } = sessionHost(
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
    const { typeTurn } = sessionHost(
      sdk,
      { HOME: ownerHome(), SHELL: "/nonexistent/shell" },
      { filename: path.join(root, "dist", "agent-host.js"), platform: process.platform, arch: process.arch },
    );

    typeTurn("hi");

    expect(sdk.queries[0]!.options).not.toHaveProperty("pathToClaudeCodeExecutable");
  });
});

describe("packaging the Mac app", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
    build: {
      productName: string;
      files: string[];
      mac: { target: unknown };
      asar: boolean;
      asarUnpack: string[];
    };
  };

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
      // The sandbox runtime and what it loads: the next test reads why.
      "node_modules/@anthropic-ai/sandbox-runtime/**",
      "node_modules/@pondwader/socks5-server/**",
      "node_modules/commander/**",
      "node_modules/node-forge/**",
      "node_modules/zod/**",
    ]);
    const agentHost = readFileSync(path.join(outdir, "agent-host.js"), "utf8");
    expect(agentHost).toContain('require("@anthropic-ai/claude-agent-sdk")');
  });

  it("unpacks the sandbox runtime and every package it loads from app.asar, so srt and the files it finds beside itself are outside the archive", () => {
    // What srt loads, read from the installed packages, so a new dependency of it fails here.
    const loaded = new Set<string>();
    // Node's lookup: the nearest node_modules above `from` that holds the package.
    const folderOf = (name: string, from: string): string => {
      const candidate = path.join(from, "node_modules", name);
      if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
      if (path.dirname(from) === from) throw new Error(`${name} is not installed`);
      return folderOf(name, path.dirname(from));
    };
    const visit = (name: string, from: string) => {
      const folder = folderOf(name, from);
      if (loaded.has(name)) return;
      loaded.add(name);
      const { dependencies = {} } = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
      };
      for (const dependency of Object.keys(dependencies)) visit(dependency, folder);
    };
    visit("@anthropic-ai/sandbox-runtime", root);

    expect(loaded.size).toBeGreaterThan(1);
    for (const name of loaded) expect(pkg.build.asarUnpack).toContain(`node_modules/${name}/**`);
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

describe("Projects and Sessions: app data, home's AGENTS.md and the folder dialog", () => {
  it("the main process tells the agent host to keep app data in Electron's userData folder", async () => {
    const { forks } = await runMain();

    expect(forks).toHaveLength(1);
    expect(forks[0]!.options).toMatchObject({ env: { [APP_DATA_ENV]: "/userData" } });
  });

  it("the main process sends the agent host the keys saved encrypted in userData, moving an earlier plain-JSON file into it, and saves what it is sent, encrypted", async () => {
    const userData = tempDir("riffbook-userdata-");
    writeFileSync(path.join(userData, "keys.json"), JSON.stringify({ deepgram: "dg-old" }));

    const { forks } = await runMain([], {}, userData);

    expect(forks[0]!.savedKeys).toEqual([{ DEEPGRAM_API_KEY: "dg-old" }]);
    expect(existsSync(path.join(userData, "keys.json"))).toBe(false);
    forks[0]!.emit("message", {
      type: SAVE_KEYS,
      keys: { AZURE_SPEECH_KEY: "az-new", AZURE_SPEECH_REGION: "eastus" },
    });
    const onDisk = readFileSync(path.join(userData, "keys.enc"), "utf8");
    expect(onDisk).not.toMatch(/dg-old|az-new/);
    expect(statSync(path.join(userData, "keys.enc")).mode & 0o777).toBe(0o600);
    // It answers the save with every key now saved.
    expect(forks[0]!.savedKeys.at(-1)).toEqual({
      DEEPGRAM_API_KEY: "dg-old",
      AZURE_SPEECH_KEY: "az-new",
      AZURE_SPEECH_REGION: "eastus",
    });

    const { forks: restarted } = await runMain([], {}, userData);
    expect(restarted[0]!.savedKeys).toEqual([
      { DEEPGRAM_API_KEY: "dg-old", AZURE_SPEECH_KEY: "az-new", AZURE_SPEECH_REGION: "eastus" },
    ]);
  });

  it("the main process answers a save it could not make with the keys saved before", async () => {
    const userData = tempDir("riffbook-userdata-");
    // Not a directory: no key file can be written in it.
    writeFileSync(path.join(userData, "blocked"), "");

    const { forks } = await runMain([], {}, path.join(userData, "blocked"));
    forks[0]!.emit("message", { type: SAVE_KEYS, keys: { DEEPGRAM_API_KEY: "dg-new" } });

    expect(forks[0]!.savedKeys).toEqual([{}, {}]);
  });

  it("the agent host keeps Sessions where the main process says, so they outlive a restart", () => {
    const appData = tempDir("riffbook-appdata-");
    const home = tempDir("riffbook-home-");
    const repo = path.join(home, "code", "recipes");
    mkdirSync(path.join(repo, ".git"), { recursive: true });
    writeHomeAgents(home, "## Apps\n\n- recipes: `~/code/recipes`\n");
    const first = runAgentHost({ appData, env: { HOME: home } });
    const port = first.rendererPort();
    first.parentSends({ type: RENDERER_PORT }, [port]);
    port.receive({ type: "pick-project", path: repo });
    port.receive({ type: "new-session" });
    port.receive({ type: "typed-turn", text: "kept across restarts" });

    const again = runAgentHost({ appData, env: { HOME: home } });
    const next = again.rendererPort();
    again.parentSends({ type: RENDERER_PORT }, [next]);
    next.receive({ type: "pick-project", path: repo });
    next.receive({ type: "open-session", id: "1" });

    const last = next.sent.at(-1) as {
      viewModel: { screen: { interview: { entries: { text: string }[] } } };
    };
    expect(last.viewModel.screen.interview.entries.map((e) => e.text)).toEqual(["kept across restarts"]);
  });

  it("the agent host makes \"New project…\" with the owner's gh, in ~/code, points to it from ~/code/home's Apps list, and opens it", async () => {
    const home = tempDir("riffbook-home-");
    const homeRepo = path.join(home, "code", "home");
    mkdirSync(homeRepo, { recursive: true });
    writeFileSync(
      path.join(homeRepo, "AGENTS.md"),
      "# Home\n\n## Apps\n\n- notes: `~/code/notes`\n\n## Rules\n",
    );
    const bin = tempDir("riffbook-bin-");
    // Stands in for gh: logs its arguments and folder, clones (makes `<name>/.git`) and prints the URL.
    writeFileSync(
      path.join(bin, "gh"),
      '#!/bin/sh\necho "$* in $PWD, GH_PROMPT_DISABLED=$GH_PROMPT_DISABLED" >> "$HOME/gh.log"\nmkdir -p "$3/.git"\necho "https://github.com/owner/$3"\n',
      { mode: 0o755 },
    );
    // Stands in for the owner's login shell: only its PATH has gh, as for an app opened from the Finder.
    const shell = path.join(tempDir("riffbook-shell-"), "zsh");
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf '%s%s%s' ${PATH_MARKER} "${bin}:/usr/bin:/bin" ${PATH_MARKER}\n`,
      {
        mode: 0o755,
      },
    );
    const host = runAgentHost({ env: { HOME: home, SHELL: shell, PATH: "/usr/bin:/bin" } });
    const port = host.rendererPort();
    const opened = new Promise<void>((resolve) => {
      const post = port.postMessage;
      port.postMessage = (message: unknown) => {
        const count = post(message);
        if ((message as { viewModel: ViewModel }).viewModel.screen.kind === "project") resolve();
        return count;
      };
    });
    host.parentSends({ type: RENDERER_PORT }, [port]);

    port.receive({ type: "new-project" });
    port.receive({ type: "name-new-project", name: "plants", whatItIs: "A plant log" });
    port.receive({ type: "create-new-project" });
    await opened;

    const code = path.join(home, "code");
    expect(readFileSync(path.join(home, "gh.log"), "utf8")).toBe(
      `repo create plants --public --clone --description A plant log in ${code}, GH_PROMPT_DISABLED=1\n`,
    );
    expect(readFileSync(path.join(homeRepo, "AGENTS.md"), "utf8")).toBe(
      "# Home\n\n## Apps\n\n- notes: `~/code/notes`\n" +
        "- plants (A plant log): `~/code/plants`. Clone from https://github.com/owner/plants if missing. Public.\n" +
        "\n## Rules\n",
    );
    expect(existsSync(path.join(home, "AGENTS.md"))).toBe(false);
    expect((port.sent.at(-1) as { viewModel: ViewModel }).viewModel.screen).toEqual({
      kind: "project",
      project: { name: "plants", path: path.join(code, "plants") },
      sessions: [],
      building: [],
    });
  });

  it("the agent host files the Interviewer's Spec and Ticket with the owner's gh in the Project's folder, only on the owner's confirm", async () => {
    const sdk = standInAgentSdk();
    const home = ownerHome();
    const bin = tempDir("riffbook-bin-");
    // Stands in for gh: logs its arguments and folder; `issue create` prints the next issue's URL,
    // and `api` the issue's id.
    writeFileSync(
      path.join(bin, "gh"),
      '#!/bin/sh\necho "$1 $2 $3 in $PWD" >> "$HOME/gh.log"\n' +
        'if [ "$1 $2" = "issue create" ]; then n=$(grep -c "issue create" "$HOME/gh.log"); echo "https://github.com/owner/plants/issues/$n"; fi\n' +
        'if [ "$1" = "api" ] && [ "$2" != "--method" ]; then echo 900; fi\n' +
        'if [ "$1 $2" = "issue view" ]; then echo \'{"url":"https://github.com/owner/plants/issues/2","state":"OPEN","stateReason":"","labels":[{"name":"ready-for-agent"}],"closedByPullRequestsReferences":[]}\'; fi\n',
      { mode: 0o755 },
    );
    const shell = path.join(tempDir("riffbook-shell-"), "zsh");
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf '%s%s%s' ${PATH_MARKER} "${bin}:/usr/bin:/bin" ${PATH_MARKER}\n`,
      {
        mode: 0o755,
      },
    );
    const { typeTurn, lastViewModel, port } = sessionHost(sdk, {
      HOME: home,
      SHELL: shell,
      PATH: "/usr/bin:/bin",
    });
    /** Waits for the view model in which `ok` holds of the open Session's work. */
    const until = (ok: (work: SessionScreen["work"]) => boolean) =>
      new Promise<void>((resolve) => {
        const post = port.postMessage;
        const check = () => {
          const last = port.sent.findLast((m) => (m as { type: string }).type === "view-model");
          const { screen } = (last as { viewModel: ViewModel }).viewModel;
          if (screen.kind === "session" && ok(screen.work)) resolve();
        };
        port.postMessage = (message: unknown) => {
          const count = post(message);
          check();
          return count;
        };
        check();
      });

    typeTurn("A tiny plant-watering app");
    const interviewer = sdk.queries[0]!;
    expect(await interviewer.tools.spec!({ title: "Plant reminders", body: "Plants die." })).toMatchObject({
      content: [{ text: expect.stringContaining("written") as unknown }],
    });
    typeTurn("yes");
    await settle();
    expect(existsSync(path.join(home, "gh.log"))).toBe(false);
    const [spec] = lastViewModel().work.confirms;
    port.receive({ type: "confirm", id: spec!.id });
    await until((work) => work.spec !== null);

    expect(
      await interviewer.tools.ticket!({ title: "Remind me", body: "Daily.", prototype: null }),
    ).toMatchObject({
      content: [{ text: "waiting on the owner's on-screen confirm" }],
    });
    port.receive({ type: "confirm", id: lastViewModel().work.confirms[0]!.id });
    await until((work) => work.tickets.length === 1);
    // Released in the open Session: the build is followed from here, the Ticket read at once.
    await until((work) => work.build[0]?.url === "https://github.com/owner/plants/issues/2");

    const plants = path.join(home, "code", "plants");
    expect(readFileSync(path.join(home, "gh.log"), "utf8")).toBe(
      [
        `issue create --title in ${plants}`,
        `issue create --title in ${plants}`,
        `api repos/{owner}/{repo}/issues/2 --jq in ${plants}`,
        `api --method POST in ${plants}`,
        `issue edit 2 in ${plants}`,
        `issue view 2 in ${plants}`,
        "",
      ].join("\n"),
    );
    expect(lastViewModel().work.spec).toEqual({ number: 1, title: "Plant reminders", body: "Plants die." });
    expect(lastViewModel().work.tickets).toEqual([{ number: 2, title: "Remind me", held: null }]);
  });

  it("the agent host lists the apps in ~/code/home's AGENTS.md on the picker, and no other repo under ~/code", () => {
    const home = tempDir("riffbook-home-");
    for (const name of ["recipes", "scratch"])
      mkdirSync(path.join(home, "code", name, ".git"), { recursive: true });
    writeHomeAgents(
      home,
      "# Home\n\n## Apps\n\n- recipes (A recipe box): `~/code/recipes`. Clone from git@github.com:owner/recipes.git if missing. Public.\n",
    );
    const host = runAgentHost({ env: { HOME: home } });
    const port = host.rendererPort();

    host.parentSends({ type: RENDERER_PORT }, [port]);

    expect((port.sent.at(-1) as { viewModel: ViewModel }).viewModel.screen).toEqual({
      kind: "projects",
      projects: [{ name: "recipes", path: path.join(home, "code", "recipes") }],
    });
  });

  it("the agent host adopts a picked clone: its origin read by git, then on confirm its pointer line and the Kit's installer", async () => {
    const home = tempDir("riffbook-home-");
    const agents = writeHomeAgents(home, "# Home\n\n## Apps\n\n## Rules\n");
    const clone = path.join(home, "work", "side");
    mkdirSync(clone, { recursive: true });
    execFileSync("git", ["init", "-q", clone]);
    execFileSync("git", ["-C", clone, "remote", "add", "origin", "git@github.com:owner/side.git"]);
    // Stands in for the Kit's installer: logs its argument, folder and environment, and prints a PR link.
    const installer = path.join(
      home,
      "code",
      "stevieb-kit",
      "runners",
      "github-actions",
      "bin",
      "install-agent-action",
    );
    mkdirSync(path.dirname(installer), { recursive: true });
    writeFileSync(
      installer,
      '#!/bin/sh\necho "$1 in $PWD, AGENT_CLONE_ROOT=$AGENT_CLONE_ROOT AGENT_HELPERS=$AGENT_HELPERS" >> "$HOME/installer.log"\necho "workflows: https://github.com/owner/side/pull/3"\n',
      { mode: 0o755 },
    );
    // Stands in for gh: says what GitHub knows of the repo.
    const bin = path.join(home, "stand-in-bin");
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\necho "$*" >> "$HOME/gh.log"\necho '{"description":"A side project","visibility":"PUBLIC"}'\n`,
      { mode: 0o755 },
    );
    const host = runAgentHost({
      env: { HOME: home, SHELL: "/nonexistent", PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` },
    });
    const port = host.rendererPort();
    const screenOf = (message: unknown) => (message as { viewModel: ViewModel }).viewModel.screen;
    const reached = (done: (screen: ViewModel["screen"]) => boolean) =>
      new Promise<void>((resolve) => {
        const post = port.postMessage;
        port.postMessage = (message: unknown) => {
          const count = post(message);
          if (done(screenOf(message))) resolve();
          return count;
        };
      });
    host.parentSends({ type: RENDERER_PORT }, [port]);

    const confirming = reached((screen) => screen.kind === "adopt");
    port.receive({ type: "adopt-repo" });
    host.parentSends({ type: FOLDER_CHOSEN, id: 1, path: clone });
    await confirming;
    expect(screenOf(port.sent.at(-1))).toMatchObject({
      kind: "adopt",
      remote: "https://github.com/owner/side",
    });
    expect(readFileSync(agents, "utf8")).toBe("# Home\n\n## Apps\n\n## Rules\n");
    const adopted = reached((screen) => screen.kind === "adopt" && screen.adopted !== null);
    port.receive({ type: "confirm-adopt" });
    await adopted;

    expect(readFileSync(agents, "utf8")).toBe(
      "# Home\n\n## Apps\n\n- side (A side project): `~/work/side`. Clone from https://github.com/owner/side if missing. Public.\n\n## Rules\n",
    );
    expect(readFileSync(path.join(home, "gh.log"), "utf8")).toBe(
      "repo view https://github.com/owner/side --json description,visibility\n",
    );
    expect(existsSync(path.join(home, "AGENTS.md"))).toBe(false);
    expect(readFileSync(path.join(home, "installer.log"), "utf8")).toBe(
      `side in ${home}, AGENT_CLONE_ROOT=${path.join(home, "work")} AGENT_HELPERS=${path.join(home, "code", "home", "bin")}\n`,
    );
    expect(screenOf(port.sent.at(-1))).toMatchObject({
      kind: "adopt",
      adopted: { prUrl: "https://github.com/owner/side/pull/3" },
    });
    port.receive({ type: "pick-project", path: clone });
    expect(screenOf(port.sent.at(-1))).toMatchObject({
      kind: "project",
      project: { name: "side", path: clone },
    });
  });

  it('the agent host asks the main process for a folder when the owner clicks "Adopt repo…"', () => {
    const host = runAgentHost();
    const port = host.rendererPort();
    host.parentSends({ type: RENDERER_PORT }, [port]);

    port.receive({ type: "adopt-repo" });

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

    expect(dialogs).toEqual([
      { title: "Adopt repo", properties: ["openDirectory"] },
      { title: "Adopt repo", properties: ["openDirectory"] },
    ]);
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

describe("following the build", () => {
  it("the main process shows each notice the agent host sends as a macOS notification", async () => {
    const { forks, notifications } = await runMain();
    const host = forks[0]!;

    host.emit("message", {
      type: BUILD_NOTICE,
      title: "Ticket 2 needs you",
      body: "plants: Remind me to water",
    });
    host.emit("message", {
      type: BUILD_NOTICE,
      title: "Plant reminders is built",
      body: "plants: every Ticket has merged",
    });

    expect(notifications).toEqual([
      { title: "Ticket 2 needs you", body: "plants: Remind me to water" },
      { title: "Plant reminders is built", body: "plants: every Ticket has merged" },
    ]);
  });

  it("the agent host reads a Building Session's Tickets with the owner's gh at start, and sends the main process what needs the owner", async () => {
    const home = tempDir("riffbook-home-");
    const plants = path.join(home, "code", "plants");
    mkdirSync(path.join(plants, ".git"), { recursive: true });
    writeHomeAgents(home, "## Apps\n\n- plants: `~/code/plants`\n");
    const appData = tempDir("riffbook-appdata-");
    const records = path.join(appData, "projects", encodeURIComponent(plants));
    mkdirSync(records, { recursive: true });
    writeFileSync(
      path.join(records, "1.json"),
      JSON.stringify({
        id: "1",
        projectPath: plants,
        state: "Building",
        startedAt: Date.UTC(2026, 11, 9, 15),
        playbook: "discovery",
        jobs: [],
        transcript: [],
        spec: { number: 1, title: "Plant reminders", body: "Plants die." },
        tickets: [{ number: 2, title: "Remind me to water", released: true }],
      }),
    );
    const bin = tempDir("riffbook-bin-");
    // Stands in for gh: Ticket #2 is open, labelled needs-owner, with no pull request.
    writeFileSync(
      path.join(bin, "gh"),
      '#!/bin/sh\necho "$1 $2 $3 in $PWD" >> "$HOME/gh.log"\n' +
        'if [ "$1 $2" = "issue view" ]; then echo \'{"url":"https://github.com/owner/plants/issues/2","state":"OPEN","stateReason":"","labels":[{"name":"needs-owner"}],"closedByPullRequestsReferences":[]}\'; fi\n',
      { mode: 0o755 },
    );
    const shell = path.join(tempDir("riffbook-shell-"), "zsh");
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf '%s%s%s' ${PATH_MARKER} "${bin}:/usr/bin:/bin" ${PATH_MARKER}\n`,
      {
        mode: 0o755,
      },
    );

    const host = runAgentHost({ appData, env: { HOME: home, SHELL: shell, PATH: "/usr/bin:/bin" } });

    await vi.waitFor(() =>
      expect(host.toParent).toEqual([
        { type: BUILD_NOTICE, title: "Ticket 2 needs you", body: "plants: Remind me to water" },
      ]),
    );
    expect(readFileSync(path.join(home, "gh.log"), "utf8")).toBe(`issue view 2 in ${plants}\n`);
  });

  it("the agent host gives the Build tab the Project's dev URL from home's AGENTS.md, and tells the main process each dev URL named there", () => {
    const home = tempDir("riffbook-home-");
    const plants = path.join(home, "code", "plants");
    mkdirSync(path.join(plants, ".git"), { recursive: true });
    const agents = writeHomeAgents(
      home,
      "## Apps\n\n- plants: `~/code/plants`. Dev URL: https://plants-dev.example.com\n",
    );

    const host = runAgentHost({ env: { HOME: home } });
    const port = host.rendererPort();
    host.parentSends({ type: RENDERER_PORT }, [port]);
    port.receive({ type: "pick-project", path: plants });
    port.receive({ type: "new-session" });

    const last = port.sent.findLast((m) => (m as { type: string }).type === "view-model");
    const { screen } = (last as { viewModel: ViewModel }).viewModel;
    expect((screen as SessionScreen).work.devUrl).toBe("https://plants-dev.example.com/");
    expect(host.toParent).toEqual([{ type: DEV_URLS, urls: ["https://plants-dev.example.com/"] }]);

    // The line loses its dev URL: the main process is told, once, that none is named now.
    writeFileSync(agents, "## Apps\n\n- plants: `~/code/plants`\n");
    port.receive({ type: "show-projects" });
    port.receive({ type: "show-projects" });
    expect(host.toParent).toEqual([
      { type: DEV_URLS, urls: ["https://plants-dev.example.com/"] },
      { type: DEV_URLS, urls: [] },
    ]);
  });

  it("the Session window opens a Project's dev URL in the owner's browser once the agent host names it", async () => {
    const { forks, openHandlers, opened } = await runMain();
    const [handler] = openHandlers;
    const dev = "https://plants-dev.example.com/";

    expect(handler!({ url: dev })).toEqual({ action: "deny" });
    expect(opened).toEqual([]);

    forks[0]!.emit("message", { type: DEV_URLS, urls: [dev] });
    expect(handler!({ url: dev })).toEqual({ action: "deny" });
    expect(handler!({ url: "https://plants-dev.example.com/admin" })).toEqual({ action: "deny" });
    expect(handler!({ url: "https://evil.example/" })).toEqual({ action: "deny" });
    expect(opened).toEqual([dev]);

    forks[0]!.emit("message", { type: DEV_URLS, urls: [] });
    handler!({ url: dev });
    expect(opened).toEqual([dev]);

    // An agent host that exits takes the dev URLs it named with it.
    forks[0]!.emit("message", { type: DEV_URLS, urls: [dev] });
    forks[0]!.emit("exit", 1);
    handler!({ url: dev });
    expect(opened).toEqual([dev]);
  });

  it("the Session window opens the Build tab's GitHub links in the owner's browser, and no window of its own", async () => {
    const { openHandlers, opened } = await runMain();
    const [handler] = openHandlers;
    expect(openHandlers).toHaveLength(1);

    expect(handler!({ url: "https://github.com/owner/plants/issues/2" })).toEqual({ action: "deny" });
    expect(handler!({ url: "https://github.com.evil.example/x" })).toEqual({ action: "deny" });
    expect(handler!({ url: "http://github.com/owner/plants/pull/9" })).toEqual({ action: "deny" });
    expect(handler!({ url: "file:///etc/passwd" })).toEqual({ action: "deny" });

    expect(opened).toEqual(["https://github.com/owner/plants/issues/2"]);
  });
});

/**
 * A login shell's PATH whose first folder holds the owner's `node` (never run: the tests stand in
 * for `node:child_process`), then `/usr/bin:/bin`.
 */
function pathWithNode(): string {
  const bin = tempDir("riffbook-bin-");
  writeFileSync(path.join(bin, "node"), "#!/bin/sh\n");
  chmodSync(path.join(bin, "node"), 0o755);
  return `${bin}:/usr/bin:/bin`;
}

describe("the main process runs each prototype's dev server, sandboxed", () => {
  /** Stands in for `node:child_process`: records each spawn, whose output and exit the test makes. */
  function standInSpawn() {
    const spawned: Array<{
      command: string;
      args: string[];
      options: { cwd: string; env: Record<string, string> };
      settings: unknown;
      print(text: string): void;
      exit(code: number): void;
      signals: string[];
    }> = [];
    const spawn = (
      command: string,
      args: string[],
      options: { cwd: string; env: Record<string, string> },
    ) => {
      const out: Array<(text: string) => void> = [];
      const exits: Array<(code: number) => void> = [];
      const record = {
        command,
        args,
        options,
        // The sandbox's rules, read now: the file goes when the command exits.
        settings: JSON.parse(readFileSync(args[args.indexOf("--settings") + 1]!, "utf8")) as unknown,
        print: (text: string) => out.forEach((handler) => handler(text)),
        exit: (code: number) => exits.forEach((handler) => handler(code)),
        signals: [] as string[],
      };
      spawned.push(record);
      // The test prints on stdout; stderr stays quiet.
      return {
        stdout: {
          setEncoding: () => {},
          on: (_: string, handler: (text: string) => void) => out.push(handler),
        },
        stderr: { setEncoding: () => {}, on: () => {} },
        on: (event: string, handler: (code: number) => void) => {
          if (event === "exit") exits.push(handler);
        },
        kill: (signal: string) => record.signals.push(signal),
      };
    };
    return { spawned, module: { spawn } };
  }

  it("runs Vite and tsc in the prototype's folder through the sandbox's srt, writing only there, says when Vite answers and checks TypeScript again when a file changes", async () => {
    const folder = tempDir("riffbook-prototype-");
    // Its packages already installed.
    mkdirSync(path.join(folder, "node_modules"));
    writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");
    // The agent host names it through a symlink, as macOS's `/var/folders` is `/private/var/folders`.
    const linked = path.join(tempDir("riffbook-link-"), "prototype");
    symlinkSync(folder, linked);
    // The system's temp folder too long for srt's socket path in it, as the owner's TMPDIR under
    // `/var/folders` with the test world's folders in it is (#94).
    const longTemp = path.join(tempDir("riffbook-long-temp-"), "t".repeat(60));
    mkdirSync(longTemp);
    const child = standInSpawn();
    const { forks } = await runMain([], { "node:child_process": child.module });
    const host = forks[0]!;

    const PATH = pathWithNode();
    const wasTemp = process.env.TMPDIR;
    process.env.TMPDIR = longTemp;
    try {
      host.emit("message", { type: PROTOTYPE_START, id: 3, folder: linked, PATH });
      await vi.waitFor(() => expect(child.spawned).toHaveLength(2));
    } finally {
      process.env.TMPDIR = wasTemp;
    }

    const srt = path.join(root, "node_modules", "@anthropic-ai", "sandbox-runtime", "dist", "cli.js");
    const [vite, tsc] = child.spawned;
    for (const run of [vite!, tsc!]) {
      // The owner's node, the first on their login shell's PATH, runs the sandbox's srt script:
      // not Electron's own binary as Node, under which srt cannot make its proxy's socket (#75).
      expect(run.command).toBe(path.join(PATH.split(":")[0]!, "node"));
      expect(realpathSync(run.args[0]!)).toBe(realpathSync(srt));
      expect(run.args[1]).toBe("--settings");
      expect(run.options).toMatchObject({ cwd: linked, env: { PATH, HOME: "/Users/owner" } });
      expect(run.options.env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
      // srt makes its proxy's socket in its own temp folder, TMPDIR: one Riffbook has made for
      // this command, short enough for a socket's path on macOS (104 bytes, so in `/tmp` when the
      // system's temp folder is too long), and outside what the command may write. The command's own temp folder (srt hands it as TMPDIR, `/tmp/claude`
      // unless told) is one Riffbook has made inside that, the one other place it may write.
      const { TMPDIR, CLAUDE_CODE_TMPDIR } = run.options.env;
      expect(statSync(TMPDIR!).isDirectory()).toBe(true);
      expect(Buffer.byteLength(path.join(TMPDIR!, "srt-mux-99999-zz.sock"))).toBeLessThan(104);
      expect(statSync(CLAUDE_CODE_TMPDIR!).isDirectory()).toBe(true);
      expect(path.dirname(CLAUDE_CODE_TMPDIR!)).toBe(TMPDIR);
      expect(path.dirname(TMPDIR!)).toBe(realpathSync("/tmp"));
      expect(run.settings).toMatchObject({
        // Riffbook's own keys, in Electron's userData folder, are hidden from it. Every path is
        // the real one, through no symlink: the sandbox would refuse writes to the folder otherwise.
        filesystem: {
          allowWrite: [folder, CLAUDE_CODE_TMPDIR],
          denyWrite: [],
          denyRead: expect.arrayContaining(["/userData"]) as unknown,
        },
        network: { allowedDomains: [], allowLocalBinding: true },
      });
    }
    expect(vite!.options.env.TMPDIR).not.toBe(tsc!.options.env.TMPDIR);
    const viteArgs = vite!.args.slice(vite!.args.indexOf("--") + 1);
    expect(viteArgs.slice(0, 4)).toEqual([
      path.join(linked, "node_modules", ".bin", "vite"),
      "--host",
      "127.0.0.1",
      "--port",
    ]);
    expect(tsc!.args.slice(tsc!.args.indexOf("--") + 1)).toEqual([
      path.join(linked, "node_modules", ".bin", "tsc"),
      "--noEmit",
      "--pretty",
      "false",
    ]);

    const url = `http://127.0.0.1:${viteArgs[4]}/`;
    vite!.print(`  ➜  Local:   ${url}\n`);
    vite!.print('riffbook:error {"kind":"runtime","message":"Error: boom"}\n');
    const element = {
      loc: null,
      selector: "main",
      html: "<main></main>",
      bounds: { x: 0, y: 0, width: 9, height: 9 },
    };
    vite!.print(`riffbook:pick ${JSON.stringify(element)}\n`);
    const typeError = "src/App.tsx(2,7): error TS2322: Type 'string' is not assignable to type 'number'.";
    tsc!.print(`${typeError}\n`);
    tsc!.exit(1);
    expect(host.posts).toEqual([
      [{ type: PROTOTYPE_READY, id: 3, url }],
      [{ type: PROTOTYPE_ERROR, id: 3, message: "Runtime error:\nError: boom" }],
      [{ type: PROTOTYPE_PICK, id: 3, element }],
      [{ type: PROTOTYPE_ERROR, id: 3, message: `TypeScript reports:\n${typeError}` }],
    ]);

    // TypeScript 7's watch never checks again (#92): the main process watches the folder itself.
    mkdirSync(path.join(folder, "src"));
    writeFileSync(path.join(folder, "src", "App.tsx"), 'const n: number = "x";\n');
    await vi.waitFor(() => expect(child.spawned).toHaveLength(3));
    const again = child.spawned[2]!;
    expect(again.args.slice(again.args.indexOf("--") + 2)).toEqual(["--noEmit", "--pretty", "false"]);

    host.emit("message", { type: PROTOTYPE_STOP, id: 3 });
    expect([vite!.signals, again.signals]).toEqual([["SIGTERM"], ["SIGTERM"]]);

    // When the agent host exits, its prototypes' dev servers go with it.
    host.emit("message", { type: PROTOTYPE_START, id: 4, folder, PATH: pathWithNode() });
    await vi.waitFor(() => expect(child.spawned).toHaveLength(5));
    host.emit("exit", 1);
    expect(child.spawned.slice(3).map((run) => run.signals)).toEqual([["SIGTERM"], ["SIGTERM"]]);
  });

  it("the packaged main process runs the sandbox's srt unpacked beside app.asar, not the one inside it", async () => {
    const folder = tempDir("riffbook-prototype-");
    mkdirSync(path.join(folder, "node_modules"));
    writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");
    const resources = tempDir("riffbook-resources-");
    // The sandbox runtime as electron-builder lays it out: inside app.asar (here a plain folder)
    // and unpacked beside it.
    for (const archive of ["app.asar", "app.asar.unpacked"]) {
      const runtime = path.join(resources, archive, "node_modules", "@anthropic-ai", "sandbox-runtime");
      mkdirSync(path.join(runtime, "dist"), { recursive: true });
      writeFileSync(
        path.join(runtime, "package.json"),
        JSON.stringify({ name: "@anthropic-ai/sandbox-runtime", type: "module" }),
      );
      writeFileSync(path.join(runtime, "dist", "cli.js"), "");
    }
    const child = standInSpawn();
    const { forks } = await runMain(
      [],
      { "node:child_process": child.module },
      "/userData",
      path.join(resources, "app.asar", "dist", "main.js"),
    );

    forks[0]!.emit("message", { type: PROTOTYPE_START, id: 3, folder, PATH: pathWithNode() });
    await vi.waitFor(() => expect(child.spawned).toHaveLength(2));

    for (const run of child.spawned) {
      expect(run.args[0]).toBe(
        path.join(
          resources,
          "app.asar.unpacked",
          "node_modules",
          "@anthropic-ai",
          "sandbox-runtime",
          "dist",
          "cli.js",
        ),
      );
      // Nothing else the outside program is given (Node, its arguments, its folder, its
      // environment, srt's rules) points inside the archive either.
      const given = [run.command, ...run.args, run.options.cwd, ...Object.values(run.options.env)];
      for (const value of [...given, JSON.stringify(run.settings)]) {
        expect(value).not.toMatch(/[\\/]app\.asar[\\/]/);
      }
    }
  });

  it("tells the agent host when the login shell's PATH has no node to run the sandbox on, and starts nothing", async () => {
    const folder = tempDir("riffbook-prototype-");
    mkdirSync(path.join(folder, "node_modules"));
    writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");
    const child = standInSpawn();
    const { forks } = await runMain([], { "node:child_process": child.module });
    const PATH = `${tempDir("riffbook-bin-")}:/nowhere`;

    forks[0]!.emit("message", { type: PROTOTYPE_START, id: 3, folder, PATH });

    await vi.waitFor(() =>
      expect(forks[0]!.posts).toEqual([
        [
          {
            type: PROTOTYPE_ERROR,
            id: 3,
            message: `The prototype's dev server could not start:\nThere is no \`node\` on your login shell's PATH (${PATH}), which the sandbox runs on.`,
          },
        ],
      ]),
    );
    expect(child.spawned).toEqual([]);
  });
});

describe("the Web view shows the running prototype", () => {
  it("the main process lays only a running prototype's page over the Session window's Web view, sandboxed, and closes it when it stops", async () => {
    const folder = tempDir("riffbook-prototype-");
    mkdirSync(path.join(folder, "node_modules"));
    writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");
    const printers: Array<(text: string) => void> = [];
    let url = "";
    const spawn = (_command: string, args: string[]) => {
      // Only Vite says where it answers: on the port Riffbook picks.
      const viteRun = args.some((arg) => arg.endsWith(path.join(".bin", "vite")));
      if (viteRun) url = `http://127.0.0.1:${args[args.indexOf("--port") + 1]}/`;
      return {
        stdout: {
          setEncoding: () => {},
          on: (_: string, handler: (text: string) => void) => viteRun && printers.push(handler),
        },
        stderr: { setEncoding: () => {}, on: () => {} },
        on: () => {},
        kill: () => {},
      };
    };
    const { forks, ipcHandlers, windowPages, webViews, partitions } = await runMain([], {
      "node:child_process": { spawn },
    });
    const place = ipcHandlers.get(WEB_VIEW)!;
    const page = windowPages[0];
    const bounds = { x: 600, y: 40, width: 680, height: 760 };

    // Its permissions all refused.
    expect(partitions.map((p) => p.name)).toEqual([webViewOptions().webPreferences!.partition]);
    const answers: boolean[] = [];
    partitions[0]!.request!(null, "media", (granted) => answers.push(granted));
    expect([answers, partitions[0]!.check!()]).toEqual([[false], false]);

    // Nothing runs there yet: nothing is shown, whatever the renderer asks.
    place({ sender: page }, { url: "http://127.0.0.1:5199/", bounds });
    expect(webViews).toEqual([]);

    forks[0]!.emit("message", { type: PROTOTYPE_START, id: 3, folder, PATH: pathWithNode() });
    await vi.waitFor(() => expect(printers).toHaveLength(1));
    printers[0]!(`  ➜  Local:   ${url}\n`);

    place({ sender: page }, { url: "https://evil.example/", bounds });
    place({ sender: page }, { url, bounds: "everywhere" });
    // Another page's ask is not the Session window's.
    place({ sender: {} }, { url, bounds });
    expect(webViews).toEqual([]);

    place({ sender: page }, { url, bounds });
    place({ sender: page }, { url: null, bounds: null });
    place({ sender: page }, { url, bounds });
    expect(webViews).toEqual([
      {
        options: webViewOptions(),
        loaded: [url],
        bounds: [bounds, bounds],
        visible: [false, true],
        closed: false,
      },
    ]);

    // Pick mode reaches the page's pick overlay.
    place({ sender: page }, { url, bounds, picking: true });
    expect(webViews[0]!.ran).toEqual([`window.postMessage({"type":"${PICK_MODE}","on":true}, "*")`]);

    forks[0]!.emit("message", { type: PROTOTYPE_STOP, id: 3 });
    expect(webViews[0]!.closed).toBe(true);
    place({ sender: page }, { url, bounds });
    expect(webViews).toHaveLength(1);
  });

  it("the main process answers the agent host's screenshot of a prototype with its page in the Web view, or says why there is none", async () => {
    const folder = tempDir("riffbook-prototype-");
    mkdirSync(path.join(folder, "node_modules"));
    writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");
    const printers: Array<(text: string) => void> = [];
    let url = "";
    const spawn = (_command: string, args: string[]) => {
      const viteRun = args.some((arg) => arg.endsWith(path.join(".bin", "vite")));
      if (viteRun) url = `http://127.0.0.1:${args[args.indexOf("--port") + 1]}/`;
      return {
        stdout: {
          setEncoding: () => {},
          on: (_: string, handler: (text: string) => void) => viteRun && printers.push(handler),
        },
        stderr: { setEncoding: () => {}, on: () => {} },
        on: () => {},
        kill: () => {},
      };
    };
    const { forks, ipcHandlers, windowPages } = await runMain([], { "node:child_process": { spawn } });
    const host = forks[0]!;
    const taken = () =>
      host.posts.flat().filter((m) => (m as { type: string }).type === PROTOTYPE_SCREENSHOT_TAKEN);
    host.emit("message", { type: PROTOTYPE_START, id: 3, folder, PATH: pathWithNode() });
    await vi.waitFor(() => expect(printers).toHaveLength(1));
    printers[0]!(`  ➜  Local:   ${url}\n`);

    // Running, but not in the Web view yet.
    host.emit("message", { type: PROTOTYPE_SCREENSHOT, id: 3, shot: 1 });
    ipcHandlers.get(WEB_VIEW)!(
      { sender: windowPages[0] },
      { url, bounds: { x: 600, y: 40, width: 680, height: 760 } },
    );
    host.emit("message", { type: PROTOTYPE_SCREENSHOT, id: 3, shot: 2 });
    // A prototype it does not run.
    host.emit("message", { type: PROTOTYPE_SCREENSHOT, id: 4, shot: 3 });
    await vi.waitFor(() => expect(taken()).toHaveLength(3));

    expect(taken()).toEqual([
      {
        type: PROTOTYPE_SCREENSHOT_TAKEN,
        id: 3,
        shot: 1,
        error: "the Web view is not showing this prototype now",
      },
      {
        type: PROTOTYPE_SCREENSHOT_TAKEN,
        id: 4,
        shot: 3,
        error: "the Web view is not showing this prototype now",
      },
      {
        type: PROTOTYPE_SCREENSHOT_TAKEN,
        id: 3,
        shot: 2,
        png: Buffer.from(`PNG of ${url}`).toString("base64"),
      },
    ]);
  });

  it("the main process closes the prototype's page when the Session window closes, though the prototype runs on", async () => {
    const folder = tempDir("riffbook-prototype-");
    mkdirSync(path.join(folder, "node_modules"));
    writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");
    const printers: Array<(text: string) => void> = [];
    let url = "";
    const spawn = (_command: string, args: string[]) => {
      const viteRun = args.some((arg) => arg.endsWith(path.join(".bin", "vite")));
      if (viteRun) url = `http://127.0.0.1:${args[args.indexOf("--port") + 1]}/`;
      return {
        stdout: {
          setEncoding: () => {},
          on: (_: string, handler: (text: string) => void) => viteRun && printers.push(handler),
        },
        stderr: { setEncoding: () => {}, on: () => {} },
        on: () => {},
        kill: () => {},
      };
    };
    const { forks, ipcHandlers, windowPages, windowEvents, webViews } = await runMain([], {
      "node:child_process": { spawn },
    });
    forks[0]!.emit("message", { type: PROTOTYPE_START, id: 3, folder, PATH: pathWithNode() });
    await vi.waitFor(() => expect(printers).toHaveLength(1));
    printers[0]!(`  ➜  Local:   ${url}\n`);
    const place = ipcHandlers.get(WEB_VIEW)!;
    place({ sender: windowPages[0] }, { url, bounds: { x: 600, y: 40, width: 680, height: 760 } });
    expect(webViews.map((view) => view.closed)).toEqual([false]);

    // The owner closes the window (⌘W); on the Mac, Riffbook keeps running.
    for (const [event, handler] of windowEvents) if (event === "close" || event === "closed") handler();

    expect(webViews.map((view) => view.closed)).toEqual([true]);
    // The closed window's page asks no more.
    place({ sender: windowPages[0] }, { url, bounds: { x: 600, y: 40, width: 680, height: 760 } });
    expect(webViews).toHaveLength(1);
  });
});

type FakeFork = {
  options: unknown;
  /** What the main process posts it, but for the saved keys it sends first. */
  posts: unknown[][];
  /** The saved keys the main process sent it. */
  savedKeys: unknown[];
  emit(event: string, message: unknown): void;
};

/** Runs the bundled main process against a stand-in `electron`, through `app.whenReady`. */
async function runMain(
  dialogAnswers: Array<{ canceled: boolean; filePaths: string[] } | Error> = [],
  standIns: Record<string, unknown> = {},
  /** Electron's userData folder; `/userData`, never written to, by default. */
  userData = "/userData",
  /** Where the bundle sits; the repo's `dist/`, where the packages are in node_modules, by default. */
  filename = path.join(root, "dist", "main.js"),
) {
  const hostPosts: unknown[][] = [];
  const pagePosts: unknown[][] = [];
  const loadHandlers: Array<() => void> = [];
  const forks: FakeFork[] = [];
  const dialogs: Array<{ title?: string; properties?: string[] }> = [];
  const notifications: Array<{ title: string; body: string }> = [];
  const opened: string[] = [];
  const openHandlers: Array<(details: { url: string }) => { action: string }> = [];
  const ipcHandlers = new Map<string, (event: { sender: unknown }, message: unknown) => void>();
  const windowPages: unknown[] = [];
  /** The handlers the main process puts on its windows' own events (`close`, `closed`), in order. */
  const windowEvents: Array<[string, () => void]> = [];
  /** Each WebContentsView made: its options, what it loaded, where it was put and whether it shows. */
  const webViews: Array<{
    options: unknown;
    loaded: string[];
    bounds: unknown[];
    visible: boolean[];
    closed: boolean;
    /** The scripts run in its page. */
    ran?: string[];
  }> = [];
  const partitions: Array<{
    name: string;
    request?: (page: unknown, permission: string, answer: (granted: boolean) => void) => void;
    check?: () => boolean;
  }> = [];
  let channels = 0;
  const electron = {
    ipcMain: {
      on: (channel: string, handler: (event: { sender: unknown }, message: unknown) => void) =>
        ipcHandlers.set(channel, handler),
    },
    session: {
      fromPartition: (name: string) => {
        const partition: (typeof partitions)[number] = { name };
        partitions.push(partition);
        return {
          setPermissionRequestHandler: (handler: NonNullable<typeof partition.request>) =>
            (partition.request = handler),
          setPermissionCheckHandler: (handler: () => boolean) => (partition.check = handler),
        };
      },
    },
    WebContentsView: class {
      private readonly record: (typeof webViews)[number];
      constructor(options: unknown) {
        this.record = { options, loaded: [], bounds: [], visible: [], closed: false };
        webViews.push(this.record);
      }
      setBounds(bounds: unknown) {
        this.record.bounds.push(bounds);
      }
      setVisible(visible: boolean) {
        this.record.visible.push(visible);
      }
      webContents = {
        loadURL: (url: string) => {
          this.record.loaded.push(url);
          return Promise.resolve();
        },
        setWindowOpenHandler: () => {},
        on: () => {},
        executeJavaScript: (code: string) => {
          (this.record.ran ??= []).push(code);
          return Promise.resolve();
        },
        close: () => {
          this.record.closed = true;
        },
        // The page as drawn: a PNG of the URL it loaded.
        capturePage: () =>
          promised(() => ({
            isEmpty: () => false,
            toPNG: () => Buffer.from(`PNG of ${this.record.loaded.at(-1)}`),
          })),
      };
    },
    Notification: class {
      static isSupported = () => true;
      constructor(private readonly options: { title: string; body: string }) {}
      show() {
        notifications.push(this.options);
      }
    },
    shell: {
      openExternal: (url: string) => {
        opened.push(url);
        return Promise.resolve();
      },
    },
    app: {
      whenReady: () => Promise.resolve(),
      on: () => {},
      getPath: (name: string) => (name === "userData" ? userData : `/${name}`),
    },
    // Stands in for the Keychain-backed encryption: tagged and reversed, so no key is on disk as it was typed.
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(`enc:${[...plain].reverse().join("")}`),
      decryptString: (encrypted: Buffer) => [...encrypted.toString().slice(4)].reverse().join(""),
    },
    dialog: {
      showOpenDialog: (options: { title?: string; properties?: string[] }) => {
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
          savedKeys: [],
          on: (event: string, handler: (message: unknown) => void) => handlers.set(event, handler),
          emit: (event, message) => handlers.get(event)?.(message),
          postMessage: (...args: unknown[]) => {
            const [message] = args as [{ type?: unknown; keys?: unknown }];
            if (message?.type === SAVED_KEYS) fork.savedKeys.push(message.keys);
            else fork.posts.push(args);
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
      contentView = { addChildView: () => {}, removeChildView: () => {} };
      on = (event: string, handler: () => void) => windowEvents.push([event, handler]);
      constructor() {
        windowPages.push(this.webContents);
      }
      webContents = {
        on: (event: string, handler: () => void) => event === "did-finish-load" && loadHandlers.push(handler),
        postMessage: (...args: unknown[]) => pagePosts.push(args),
        setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) =>
          openHandlers.push(handler),
      };
      loadFile = () => Promise.resolve();
    },
  };

  runBundle(
    "main.js",
    electron,
    {
      process: {
        platform: "darwin",
        env: { HOME: "/Users/owner" },
        execPath: "/Applications/Riffbook.app/electron",
      },
      console,
      __filename: filename,
      setImmediate,
      URL,
    },
    standIns,
  );
  await Promise.resolve();
  return {
    hostPosts,
    pagePosts,
    loadHandlers,
    forks,
    dialogs,
    notifications,
    opened,
    openHandlers,
    ipcHandlers,
    windowPages,
    windowEvents,
    webViews,
    partitions,
  };
}

/** A home folder whose `~/.claude/plugins/installed_plugins.json` lists the given plugins. */
function ownerHome(
  plugins: Record<string, unknown> = {
    "stevieb-kit@stevieb": [{ installPath: "/plugins/stevieb-kit/0.4.0" }],
    "mattpocock-skills@claude-plugins-official": [{ installPath: "/plugins/mattpocock-skills/2.1.0" }],
    "pstack@stevieb": [{ installPath: "/plugins/pstack/1.0.0" }],
  },
): string {
  const home = mkdtempSync(path.join(temp, "riffbook-home-"));
  mkdirSync(path.join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(path.join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins }));
  // One app in home's AGENTS.md, for the Session the Interviewer runs in.
  mkdirSync(path.join(home, "code", "plants", ".git"), { recursive: true });
  writeHomeAgents(home, "## Apps\n\n- plants: `~/code/plants`\n");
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
        nextInput: async (): Promise<unknown> => (await input.next()).value,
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

/**
 * Runs the bundled agent host with a stand-in parent port; app data goes to `appData`. `sdk`
 * stands in for the Agent SDK (else the real one is loaded, and never queried); `where` is the
 * file, platform and arch the bundle runs as.
 */
function runAgentHost(
  options: {
    appData?: string;
    env?: Record<string, string>;
    sdk?: ReturnType<typeof standInAgentSdk>;
    where?: { filename: string; platform: string; arch: string };
    /** The network, for Azure Speech; absent in most tests. */
    fetch?: unknown;
    /** The keys the main process sends as saved in Voice settings; none by default, null to send nothing yet. */
    savedKeys?: Record<string, string> | null;
  } = {},
) {
  const appData = options.appData ?? tempDir("riffbook-appdata-");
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
    {
      process: {
        parentPort,
        // A home of its own unless the test names one, so the owner's real home (`~/.config/riffbook/.env`) never counts.
        env: { HOME: tempDir("riffbook-home-"), ...options.env, [APP_DATA_ENV]: appData },
        platform: options.where?.platform,
        arch: options.where?.arch,
      },
      // Where the bundle runs from; undefined (as in most tests) finds no SDK to resolve.
      __filename: options.where?.filename,
      structuredClone,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      AbortController,
      URL,
      fetch: options.fetch,
    },
    options.sdk ? { "@anthropic-ai/claude-agent-sdk": options.sdk.module } : {},
  );
  const parentSends = (data: unknown, ports: unknown[] = []) =>
    parentHandlers.forEach((handle) => handle({ data, ports }));
  // As the main process does, first of all.
  if (options.savedKeys !== null)
    parentSends({ type: SAVED_KEYS, keys: options.savedKeys ?? {}, canSave: true });

  return {
    toParent,
    parentSends,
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

type SessionScreen = Extract<ViewModel["screen"], { kind: "session" }>;

/** The agent host with a Session open in `~/code/plants`, ready for typed turns. */
function sessionHost(
  sdk: ReturnType<typeof standInAgentSdk>,
  env: Record<string, string>,
  where?: { filename: string; platform: string; arch: string },
  network?: { appData: string; fetch: unknown; savedKeys?: Record<string, string> },
) {
  const host = runAgentHost({ env, sdk, where, ...network });
  const port = host.rendererPort();
  host.parentSends({ type: RENDERER_PORT }, [port]);
  port.receive({ type: "pick-project", path: path.join(env.HOME!, "code", "plants") });
  port.receive({ type: "new-session" });
  const lastViewModel = () => {
    const last = port.sent.findLast((m) => (m as { type: string }).type === "view-model");
    const { screen } = (last as { viewModel: ViewModel }).viewModel;
    expect(screen.kind).toBe("session");
    return screen as SessionScreen;
  };
  lastViewModel();
  return {
    typeTurn: (text: string) => port.receive({ type: "typed-turn", text }),
    lastViewModel,
    port,
    host,
  };
}
