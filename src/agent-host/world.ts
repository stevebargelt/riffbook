// The real adapters the agent host gives the Session engine, and the one module in the
// agent host that reads the clock, the environment and the owner's files. Speech, turn
// events, the issue tracker and the prototype runner are not built yet: each does nothing
// until the ticket that brings it.

import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import * as path from "node:path";
import type { Clock, SessionAdapters } from "../engine/adapters";
import { claudeExecutableOutsideAsar, pathFromShellOutput, PRINT_PATH } from "./job-setup";
import { APP_DATA_ENV, CHOOSE_FOLDER, FOLDER_CHOSEN } from "../shared/ports";
import { githubRemote, repoAdopter, type RunTool } from "./adopt-repo";
import { fileAppData } from "./app-data";
import { listApps } from "./home-apps";
import { newProjectCreator, type RunGh } from "./new-project";
import { inspectFolder } from "./project-folders";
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

export function realAdapters(): SessionAdapters {
  const appDataDir = process.env[APP_DATA_ENV];
  if (!appDataDir) throw new Error(`The agent host needs ${APP_DATA_ENV}, set by the main process.`);
  const codeDir = path.join(home(), "code");
  // The home repo, whose AGENTS.md lists every Project in its `## Apps` list.
  const homeRepo = path.join(codeDir, "home");
  return {
    clock: systemClock,
    projects: {
      apps: () => listApps(path.join(homeRepo, "AGENTS.md"), home()),
      inspect: inspectFolder,
      chooseFolder: folderDialog(),
      githubRemote: (folder) => githubRemote(folder, run(30_000)),
      // The installer fetches, pushes and opens a pull request: it can take minutes.
      adopt: repoAdopter({ homeDir: home(), homeRepo, run: run(600_000) }),
      newProjectPath: (name) => path.join(codeDir, name),
      create: newProjectCreator({ codeDir, homeDir: home(), homeRepo, gh }),
    },
    appData: fileAppData(appDataDir),
    turnEvents: { subscribe: () => () => {} },
    speech: { speak: () => {}, stop: () => {} },
    // Jobs still run in the owner's home folder, with read-only tools, not in the Session's Project.
    jobs: sdkJobs({
      env: process.env,
      loginShellPath,
      installedPlugins,
      claudeExecutable: claudeExecutable(),
      cwd: home(),
    }),
    issues: {
      createIssue: () => Promise.reject(new Error("The issue tracker is not connected yet.")),
    },
    prototypes: { start: () => {}, stop: () => {} },
  };
}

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
