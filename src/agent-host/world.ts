// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the console, the environment, the network and the
// owner's files. The prototype runner makes the Session's worktree and starts its prototype
// from the template, and asks the main process to run its dev server.

import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import * as path from "node:path";
import type {
  Clock,
  Keys,
  KeyValues,
  PickedElement,
  ProjectRef,
  PrototypeCalls,
  SessionAdapters,
} from "../engine/adapters";
import { azureSpeechKey, deepgramKey, voiceKeys } from "../engine/keys";
import { azureSpeech, type AzureSpeechWorld } from "./azure-speech";
import { parseEnvFile } from "./env-file";
import type { SpeechPlayer } from "./renderer-link";
import { claudeExecutableOutsideAsar, pathFromShellOutput, PRINT_PATH } from "./job-setup";
import {
  APP_DATA_ENV,
  CHOOSE_FOLDER,
  DEV_URLS,
  FOLDER_CHOSEN,
  PROTOTYPE_ERROR,
  PROTOTYPE_PICK,
  PROTOTYPE_READY,
  PROTOTYPE_SCREENSHOT,
  PROTOTYPE_SCREENSHOT_TAKEN,
  PROTOTYPE_START,
  PROTOTYPE_STOP,
  SAVE_KEYS,
  SAVED_KEYS,
} from "../shared/ports";
import { githubRemote, repoAdopter, type RunTool } from "./adopt-repo";
import { fileAppData } from "./app-data";
import { fluxTurnEvents } from "./flux";
import { ghIssueTracker } from "./gh-issues";
import { listApps } from "./home-apps";
import { newProjectCreator, type RunGh } from "./new-project";
import { inspectFolder } from "./project-folders";
import {
  headOf,
  prototypeWorktree,
  prototypeWorktreeOf,
  pullInMain,
  savePrototype,
  takenSessionIds,
  worktreeQueue,
  type RunGit,
  type RunGitSync,
} from "./prototype-worktree";
import { sdkJobs } from "./sdk-jobs";

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * An app opened from the Finder gets a bare PATH; the owner's shell has the real one. It is
 * read from an interactive login shell, so a PATH set in `.zshrc` (nvm, say) counts too.
 */
function loginShellPath(): string | undefined {
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const output = execFileSync(shell, ["-ilc", PRINT_PATH], {
      encoding: "utf8",
      timeout: 5_000,
      // An interactive shell ignores SIGTERM, so one stuck in a startup file would outlive the timeout.
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return pathFromShellOutput(output);
  } catch {
    return undefined;
  }
}

/**
 * The `claude` binary to run when the app is packaged: the Agent SDK would find it inside
 * `app.asar`, where it cannot be run. Undefined when not packaged, or if it cannot be found:
 * the SDK then finds its own, or says it cannot.
 */
function claudeExecutable(): string | undefined {
  try {
    const sdk = createRequire(__filename).resolve("@anthropic-ai/claude-agent-sdk");
    const binary = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`;
    return claudeExecutableOutsideAsar(createRequire(sdk).resolve(binary));
  } catch {
    return undefined;
  }
}

/** The owner's home folder: `HOME` when set, else what the OS says. */
function home(): string {
  return process.env.HOME || homedir();
}

function installedPlugins(): string | null {
  try {
    return readFileSync(path.join(home(), ".claude", "plugins", "installed_plugins.json"), "utf8");
  } catch {
    return null;
  }
}

/** The keys in `~/.config/riffbook/.env`, read once at start: none when it is missing. */
function envFileKeys(): KeyValues {
  try {
    return voiceKeys(parseEnvFile(readFileSync(path.join(home(), ".config", "riffbook", ".env"), "utf8")));
  } catch {
    return {};
  }
}

/**
 * The owner's keys from the environment, `~/.config/riffbook/.env` and Voice settings, held here
 * and never put in `process.env`. The main process alone can encrypt saved keys: it sent the
 * agent host those saved before, and saves each change it is sent.
 */
function keyStore(saved: KeyValues, canSave: boolean): Keys {
  const environment = voiceKeys(process.env);
  const envFile = envFileKeys();
  let current = { ...saved };
  let canSaveNow = canSave;
  const listeners: Array<() => void> = [];
  // The main process answers each save with every key then saved: a failed save is taken back.
  process.parentPort.on("message", (event: { data: unknown }) => {
    const message = event.data as { type?: unknown; keys?: unknown; canSave?: unknown } | null;
    if (message?.type !== SAVED_KEYS) return;
    const keys = typeof message.keys === "object" && message.keys !== null ? message.keys : {};
    current = voiceKeys(keys as Record<string, string | undefined>);
    canSaveNow = message.canSave === true;
    for (const listener of listeners) listener();
  });
  return {
    environment: () => ({ ...environment }),
    envFile: () => ({ ...envFile }),
    saved: () => ({ ...current }),
    canSave: () => canSaveNow,
    save(change) {
      current = { ...current, ...change };
      process.parentPort.postMessage({ type: SAVE_KEYS, keys: change });
    },
    onSavedChange(listener) {
      listeners.push(listener);
    },
  };
}

/**
 * App data lives in Electron's userData folder, which the main process names in `RIFFBOOK_APP_DATA`.
 * `savedKeys` are the keys saved in Voice settings, which the main process sends, with whether it
 * can encrypt (`canSaveKeys`) any more.
 */
export function realWorld(
  savedKeys: KeyValues,
  canSaveKeys: boolean,
): {
  adapters: SessionAdapters;
  speechPlayer: SpeechPlayer;
  /** The console, for what the owner never sees. */
  log: (message: string) => void;
} {
  const appDataDir = process.env[APP_DATA_ENV];
  if (!appDataDir) throw new Error(`The agent host needs ${APP_DATA_ENV}, set by the main process.`);
  const codeDir = path.join(home(), "code");
  const storedKeys = keyStore(savedKeys, canSaveKeys);
  const turnEvents = fluxTurnEvents({
    openSocket(url, protocols, on) {
      const socket = new WebSocket(url, protocols);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => on.open();
      socket.onmessage = (event) => on.message(event.data);
      socket.onclose = () => on.close();
      socket.onerror = () => on.error();
      return socket;
    },
    deepgramKey: () => deepgramKey(storedKeys),
    log: (message) => console.error(message),
    now: () => systemClock.now(),
  });
  // Flux connects again, at once, whenever the Deepgram key in use changes.
  let deepgramInUse = deepgramKey(storedKeys);
  const deepgramMayHaveChanged = () => {
    const now = deepgramKey(storedKeys);
    if (now === deepgramInUse) return;
    deepgramInUse = now;
    turnEvents.keyChanged();
  };
  storedKeys.onSavedChange(deepgramMayHaveChanged);
  const keys: Keys = {
    ...storedKeys,
    save(change) {
      storedKeys.save(change);
      deepgramMayHaveChanged();
    },
  };
  const voice = azureSpeech({
    fetch: (url, init) => fetch(url, init) as unknown as ReturnType<AzureSpeechWorld["fetch"]>,
    azureKey: () => azureSpeechKey(storedKeys),
    now: () => systemClock.now(),
    log: (message) => console.error(message),
  });
  // The home repo, whose AGENTS.md lists every Project in its `## Apps` list.
  const homeRepo = path.join(codeDir, "home");
  const worktreesDir = path.join(codeDir, "worktrees");
  // Git work on a Session's worktree, one at a time: its Jobs' saves and making it again.
  const inTurn = worktreeQueue();
  const devServers = prototypeServers();
  const tellDevUrls = devUrlTeller();
  const adapters: SessionAdapters = {
    clock: systemClock,
    projects: {
      apps: () => tellDevUrls(listApps(path.join(homeRepo, "AGENTS.md"), home())),
      inspect: inspectFolder,
      chooseFolder: folderDialog(),
      githubRemote: (folder) => githubRemote(folder, run(30_000)),
      // The installer fetches, pushes and opens a pull request: it can take minutes.
      adopt: repoAdopter({ homeDir: home(), homeRepo, run: run(600_000) }),
      newProjectPath: (name) => path.join(codeDir, name),
      create: newProjectCreator({ codeDir, homeDir: home(), homeRepo, gh }),
    },
    appData: fileAppData(appDataDir),
    turnEvents,
    keys,
    speech: voice,
    // Jobs run in the owner's home folder, not in the Session's Project, with read-only tools:
    // a prototype Job may also write in `~/code/worktrees`.
    jobs: sdkJobs({
      env: process.env,
      loginShellPath,
      installedPlugins,
      claudeExecutable: claudeExecutable(),
      cwd: home(),
      prototypesDir: worktreesDir,
      // The owner's keys: their `.env` and Riffbook's app data, where the saved ones are.
      hiddenDirs: [path.join(home(), ".config", "riffbook"), appDataDir],
    }),
    // The Spec and its Tickets, in the Project's repo, through the owner's `gh`.
    issues: ghIssueTracker(gh),
    // The Session's worktree, made, started from Riffbook's prototype template, pushed and handed
    // to the Job; then the main process runs its dev server, sandboxed, and shows it in the Web
    // view, which screenshots it. What the Job writes is committed and pushed, "pull in main"
    // rebases it onto `main`, and no two of these run git in one worktree at once.
    prototypes: {
      takenSessionIds: (projectPath) => takenSessionIds({ worktreesDir, git: gitSync }, projectPath),
      start(request, calls) {
        let stopped = false;
        let server: DevServer | undefined;
        const where = prototypeWorktreeOf(worktreesDir, request).path;
        // Where this prototype's Job last had the Session's branch: its pull in main tells it what
        // came in since, even after another prototype's pull rebased the shared branch (#93).
        let since = "HEAD";
        const made = inTurn(where, async () => {
          const worktree = await prototypeWorktree(
            { worktreesDir, templateDir: PROTOTYPE_TEMPLATE_DIR, git },
            request,
          );
          since = await headOf(git, worktree);
          return worktree;
        });
        made.then(
          (worktree) => {
            if (stopped) return;
            calls.folder(worktree.prototype, worktree.branch);
            server = devServers.start(worktree.prototype, loginShellPath() ?? process.env.PATH ?? "", calls);
          },
          (error: unknown) => {
            const why = `The prototype's worktree for "${request.purpose}" failed: ${error instanceof Error ? error.message : String(error)}`;
            console.error(why);
            // Its Job tells the owner, who may need to act (start a new Session, say: #78).
            if (!stopped) calls.error(why);
          },
        );
        return {
          save() {
            return inTurn(where, () =>
              made.then((worktree) => savePrototype(git, worktree, request.purpose)),
            );
          },
          pullInMain() {
            return inTurn(where, () =>
              made.then(async (worktree) => {
                const brought = await pullInMain(git, worktree, request.purpose, since);
                since = await headOf(git, worktree);
                return brought;
              }),
            );
          },
          screenshot() {
            return server ? server.screenshot() : Promise.reject(new Error("its dev server has not started"));
          },
          stop() {
            stopped = true;
            server?.stop();
          },
        };
      },
    },
  };
  return { adapters, speechPlayer: voice, log: (message) => console.error(message) };
}

/** Riffbook's prototype template, which the build copies beside the agent host's bundle. */
const PROTOTYPE_TEMPLATE_DIR = path.join(__dirname, "prototype-template");

/**
 * Runs the owner's tools (`git`, `gh`, the Kit's installer) on their login shell's PATH, with no
 * terminal to prompt on, giving up after `timeout` ms.
 */
const run =
  (timeout: number): RunTool =>
  (file, args, options) =>
    new Promise((resolve, reject) => {
      const env = { ...process.env, PATH: loginShellPath() ?? process.env.PATH, ...options.env };
      const child = execFile(file, args, { cwd: options.cwd, env, timeout }, (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        reject(new Error(missing ? `${file} is not installed` : stderr.trim() || error.message));
      });
      child.stdin?.end();
    });

/** The owner's `gh`, never prompting: it fails instead. */
const gh: RunGh = (args, cwd) =>
  run(120_000)("gh", args, { cwd, env: { GH_PROMPT_DISABLED: "1" } }).catch((error: Error) => {
    throw error.message === "gh is not installed" ? new Error("the GitHub CLI (gh) is not installed") : error;
  });

/** The owner's `git`, never prompting: it fails instead. */
const git: RunGit = (args, cwd) => run(120_000)("git", args, { cwd, env: { GIT_TERMINAL_PROMPT: "0" } });

/** The owner's `git`, waited for: only for quick local reads, never the network. */
const gitSync: RunGitSync = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    env: { ...process.env, PATH: loginShellPath() ?? process.env.PATH, GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** A prototype's dev server the main process runs: a screenshot of its page in the Web view, and its end. */
interface DevServer {
  /** A base64 PNG of the page as the Web view shows it; rejects with why there is none. */
  screenshot(): Promise<string>;
  stop(): void;
}

/**
 * Asks the main process, which owns the prototype runners, to run a prototype's dev server in
 * `folder` with the owner's `PATH`, and passes on what it says about it until it is stopped.
 */
function prototypeServers(): {
  start(folder: string, PATH: string, calls: Pick<PrototypeCalls, "ready" | "error" | "pick">): DevServer;
} {
  const running = new Map<number, Pick<PrototypeCalls, "ready" | "error" | "pick">>();
  /** The screenshots asked for and not yet answered, by `shot`. */
  const shots = new Map<number, { id: number; answer(said: { png?: unknown; error?: unknown }): void }>();
  let nextId = 0;
  let nextShot = 0;
  process.parentPort.on("message", (event: { data: unknown }) => {
    const said = event.data as {
      type?: unknown;
      id?: unknown;
      shot?: unknown;
      url?: unknown;
      message?: unknown;
      element?: unknown;
      png?: unknown;
      error?: unknown;
    } | null;
    if (said?.type === PROTOTYPE_SCREENSHOT_TAKEN && typeof said.shot === "number") {
      shots.get(said.shot)?.answer(said);
      shots.delete(said.shot);
      return;
    }
    const calls = typeof said?.id === "number" ? running.get(said.id) : undefined;
    if (!calls) return;
    if (said?.type === PROTOTYPE_READY && typeof said.url === "string") calls.ready(said.url);
    if (said?.type === PROTOTYPE_ERROR && typeof said.message === "string") calls.error(said.message);
    // The main process checked the element when it read it from the dev server.
    if (said?.type === PROTOTYPE_PICK && typeof said.element === "object" && said.element !== null)
      calls.pick(said.element as PickedElement);
  });
  return {
    start(folder, PATH, calls) {
      const id = ++nextId;
      running.set(id, calls);
      process.parentPort.postMessage({ type: PROTOTYPE_START, id, folder, PATH });
      return {
        screenshot() {
          if (!running.has(id)) return Promise.reject(new Error("the prototype has stopped"));
          const shot = ++nextShot;
          return new Promise<string>((resolve, reject) => {
            shots.set(shot, {
              id,
              answer: ({ png, error }) =>
                typeof png === "string" ? resolve(png) : reject(new Error(String(error ?? "no screenshot"))),
            });
            process.parentPort.postMessage({ type: PROTOTYPE_SCREENSHOT, id, shot });
          });
        },
        stop() {
          if (!running.delete(id)) return;
          process.parentPort.postMessage({ type: PROTOTYPE_STOP, id });
          // A screenshot still waiting gets no answer now: say so, so its Job is not left waiting.
          for (const [shot, waiting] of shots)
            if (waiting.id === id) {
              shots.delete(shot);
              waiting.answer({ error: "the prototype has stopped" });
            }
        },
      };
    },
  };
}

/**
 * Passes `apps` through, first telling the main process the dev URLs they name whenever those
 * differ from what it was told last (none, at start), so it opens them from the Build tab.
 */
function devUrlTeller(): <T extends ProjectRef>(apps: T[]) => T[] {
  let told = "[]";
  return (apps) => {
    const urls = [...new Set(apps.flatMap((app) => app.devUrl ?? []))].sort();
    if (JSON.stringify(urls) !== told) {
      told = JSON.stringify(urls);
      process.parentPort.postMessage({ type: DEV_URLS, urls });
    }
    return apps;
  };
}

/** Asks the main process to show the folder dialog, and waits for its answer. */
function folderDialog(): () => Promise<string | undefined> {
  const waiting = new Map<number, (path: string | undefined) => void>();
  let nextId = 0;
  process.parentPort.on("message", (event: { data: unknown }) => {
    const answer = event.data as { type?: unknown; id?: unknown; path?: unknown } | null;
    if (answer?.type !== FOLDER_CHOSEN || typeof answer.id !== "number") return;
    const resolve = waiting.get(answer.id);
    waiting.delete(answer.id);
    resolve?.(typeof answer.path === "string" ? answer.path : undefined);
  });
  return () =>
    new Promise((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve);
      process.parentPort.postMessage({ type: CHOOSE_FOLDER, id });
    });
}
